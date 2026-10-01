import { JobFailure } from "@verbatim/core";
import {
  allSegments,
  findTranscript,
  finishJob,
  loadCredentials,
  reportDraft,
  videoById,
  writeGeneratedNotes,
} from "@verbatim/db";
import { type JobContext, LeaseLost } from "../context";
import { latestEvery } from "../throttle";
import { redactKey } from "./transcribe";

/** How often the draft people watch is saved while the model writes. */
const DRAFT_EVERY_MS = 1_000;

/**
 * Writes AI notes from the current transcript and records which revision they came from. While
 * the model writes, the text so far is saved on the job at most once a second; the last one is
 * not saved at the end, since the finished notes replace it at once.
 */
export async function runNotes(ctx: JobContext): Promise<void> {
  const { db, job, settings } = ctx;
  const video = videoById(db, job.videoId);
  if (!video) throw new JobFailure("canceled", "视频已被删除");
  const transcript = findTranscript(db, video.id);
  if (!transcript) throw new JobFailure("internal", "还没有转录");
  const credentials = loadCredentials(db, ctx.box, job.userId, "llm");
  if (!credentials) throw new JobFailure("llm_not_configured", "请先在设置里配置 LLM");

  ctx.progress("generating", 0);
  const draft = latestEvery<string>(DRAFT_EVERY_MS, (text) => {
    try {
      reportDraft(db, job.id, settings.workerId, text);
    } catch {
      // A busy database: the next draft (a second later) tries again.
    }
  });
  let written: { markdown: string; model: string };
  try {
    written = await ctx.platforms.writeNotes(
      {
        title: video.title,
        platform: video.platform,
        sourceUrl: video.sourceUrl,
        segments: allSegments(db, video.id).map(({ startMs, endMs, text }) => ({
          startMs,
          endMs,
          text,
        })),
      },
      credentials,
      ctx.signal,
      (p) => ctx.progress("generating", p),
      draft.push,
    );
  } catch (error) {
    throw redactKey(error, credentials);
  } finally {
    draft.stop();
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
