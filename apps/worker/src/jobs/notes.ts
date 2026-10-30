import { JobFailure } from "@verbatim/core";
import {
  allSegments,
  findTranscript,
  finishJob,
  reportLive,
  resolveCredentials,
  videoById,
  writeGeneratedNotes,
} from "@verbatim/db";
import { type JobContext, LeaseLost } from "../context";
import { latestEvery } from "../throttle";
import { onLentKey, redactKey } from "./transcribe";

/** How often the thinking and draft people watch are saved while the model works. */
const LIVE_EVERY_MS = 1_000;

/**
 * Writes AI notes from the current transcript and records which revision they came from. While
 * the model thinks and writes, both so far are saved on the job together, at most once a second;
 * the last ones are not saved at the end, since the finished notes replace them at once.
 */
export async function runNotes(ctx: JobContext): Promise<void> {
  const { db, job, settings } = ctx;
  const video = videoById(db, job.videoId);
  if (!video) throw new JobFailure("canceled", "视频已被删除");
  const transcript = findTranscript(db, video.id);
  if (!transcript) throw new JobFailure("internal", "还没有转录");
  // The person's own LLM, or a lent one; notes are not counted against the allowance.
  const llm = resolveCredentials(db, ctx.box, job.userId, "llm");
  if (!llm) throw new JobFailure("llm_not_configured", "请先在设置里配置 LLM");
  const { credentials, sponsored } = llm;

  ctx.progress("generating", 0);
  const live = { draft: "", thinking: "" };
  const saved = latestEvery<typeof live>(LIVE_EVERY_MS, (latest) => {
    try {
      reportLive(db, job.id, settings.workerId, latest);
    } catch {
      // A busy database: the next save (a second later) tries again.
    }
  });
  let written: { markdown: string; model: string };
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
      ctx.signal,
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
      },
    );
  } catch (error) {
    const failure = redactKey(error, credentials);
    throw sponsored ? onLentKey(failure) : failure;
  } finally {
    saved.stop();
  }

  const at = ctx.now();
  db.transaction(
    (tx) => {
      if (!finishJob(tx, job.id, settings.workerId, { state: "succeeded" }, at))
        throw new LeaseLost();
      writeGeneratedNotes(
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
    },
    { behavior: "immediate" },
  );
}
