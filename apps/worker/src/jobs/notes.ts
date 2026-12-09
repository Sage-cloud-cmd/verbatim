import { JobFailure } from "@verbatim/core";
import {
  allSegments,
  findTranscript,
  finishJob,
  loadCredentials,
  markSeriesOverviewWanted,
  reportLive,
  videoById,
  writeGeneratedNotes,
} from "@verbatim/db";
import { type JobContext, LeaseLost } from "../context";
import { latestEvery } from "../throttle";
import { redactKey } from "./transcribe";

/** How often the thinking and draft people watch are saved while the model works. */
const LIVE_EVERY_MS = 1_000;

/** How often a running notes job looks whether the transcript it reads has been replaced. */
const WATCH_EVERY_MS = 1_000;

/**
 * How many times one job starts over because its transcript was replaced under it (speakers that
 * arrive after the text do that once). Past this the notes are written from what was read and
 * show as stale.
 */
const MAX_RESTARTS = 2;

/**
 * Writes AI notes from the current transcript and records which revision they came from. While
 * the model thinks and writes, both so far are saved on the job together, at most once a second;
 * the last ones are not saved at the end, since the finished notes replace them at once.
 *
 * If the transcript is replaced while the model works, the job starts over from the new one
 * rather than finishing notes that would be stale the moment they are saved. Returns what it did,
 * for the log.
 */
export async function runNotes(ctx: JobContext): Promise<string> {
  const { db, job, settings } = ctx;
  const video = videoById(db, job.videoId);
  if (!video) throw new JobFailure("canceled", "视频已被删除");
  const credentials = loadCredentials(db, ctx.box, job.userId, "llm");
  if (!credentials) throw new JobFailure("llm_not_configured", "请先在设置里配置写笔记的模型");

  for (let restarts = 0; ; restarts++) {
    const transcript = findTranscript(db, video.id);
    if (!transcript) throw new JobFailure("internal", "还没有转录");
    const mayRestart = restarts < MAX_RESTARTS;

    ctx.progress("generating", 0);
    const live = { draft: "", thinking: "" };
    const saved = latestEvery<typeof live>(LIVE_EVERY_MS, (latest) => {
      try {
        reportLive(db, job.id, settings.workerId, latest);
      } catch {
        // A busy database: the next save (a second later) tries again.
      }
    });
    const replaced = new AbortController();
    const watch = mayRestart
      ? setInterval(() => {
          try {
            if (findTranscript(db, video.id)?.revision !== transcript.revision) replaced.abort();
          } catch {
            // A busy database: the next look tries again.
          }
        }, WATCH_EVERY_MS)
      : undefined;
    let written: { markdown: string; model: string } | null = null;
    try {
      written = await ctx.platforms.writeNotes(
        {
          title: video.title,
          platform: video.platform,
          sourceUrl: video.sourceUrl,
          segments: allSegments(db, video.id).map(({ startMs, endMs, text, speaker }) =>
            speaker === undefined ? { startMs, endMs, text } : { startMs, endMs, text, speaker },
          ),
        },
        credentials,
        AbortSignal.any([ctx.signal, replaced.signal]),
        (p) => ctx.progress("generating", p),
        {
          onDraft: (draft) => {
            live.draft = draft;
            saved.push({ ...live });
          },
          onThinking: (thinking) => {
            live.thinking = thinking;
            saved.push({ ...live });
          },
          log: (line) => ctx.log(`job ${job.id}: ${line}`),
        },
      );
    } catch (error) {
      // Stopped by us because the transcript changed, not by the job's own signal: start over.
      if (!replaced.signal.aborted || ctx.signal.aborted) throw redactKey(error, credentials);
    } finally {
      clearInterval(watch);
      saved.stop();
    }

    const at = ctx.now();
    const done =
      written !== null &&
      db.transaction(
        (tx) => {
          // The last look may be up to a second old: decide on what is stored now.
          const current = findTranscript(tx, video.id);
          if (mayRestart && current && current.revision !== transcript.revision) return false;
          if (!finishJob(tx, job.id, settings.workerId, { state: "succeeded" }, at))
            throw new LeaseLost();
          const outcome = writeGeneratedNotes(
            tx,
            {
              videoId: video.id,
              markdown: written.markdown,
              model: written.model,
              transcriptRevision: transcript.revision,
              requestedAt: job.createdAt.getTime(),
            },
            at,
          );
          // The series' overview is written again once the series is quiet (see series.ts).
          if (outcome === "written") markSeriesOverviewWanted(tx, [video.id], at);
          return true;
        },
        { behavior: "immediate" },
      );
    if (done && written !== null) {
      return `${written.markdown.length} chars${restarts > 0 ? `, started over ${restarts}×` : ""}`;
    }
    // The transcript was replaced: what was written so far goes, and the page sees it go.
    try {
      reportLive(db, job.id, settings.workerId, { draft: "", thinking: "" });
    } catch {
      // A busy database: the new draft overwrites it within a second anyway.
    }
  }
}
