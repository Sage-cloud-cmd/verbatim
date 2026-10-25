import {
  type JobError,
  JobErrorCode,
  type NotesState,
  type TranscriptState,
} from "@verbatim/contract";

/** The latest job of one kind for a video, as stored. Times are epoch milliseconds. */
export type JobSnapshot = {
  state: "queued" | "running" | "succeeded" | "failed" | "canceled";
  stage: "fetching" | "transcribing" | "generating" | null;
  progress: number;
  errorCode: string | null;
  errorDetail: string | null;
  finishedAt: number | null;
};

export type VideoStatusInput = {
  /** Latest transcribe job, or null when the transcript came straight from imported subtitles. */
  transcribeJob: JobSnapshot | null;
  /** 1-based place of `transcribeJob` in the shared queue while it is queued. */
  queuePosition: number | null;
  transcript: { revision: number; updatedAt: number } | null;
  notesJob: JobSnapshot | null;
  notes: { edited: boolean; transcriptRevision: number; updatedAt: number } | null;
  /** Whether the owner has an `llm` provider configured right now. */
  hasLlm: boolean;
};

function jobError(job: JobSnapshot): JobError {
  const parsed = JobErrorCode.safeParse(job.state === "canceled" ? "canceled" : job.errorCode);
  return { code: parsed.success ? parsed.data : "internal", detail: job.errorDetail };
}

function clampProgress(progress: number): number {
  return Math.min(100, Math.max(0, Math.round(progress)));
}

/** A finished job only speaks for the video if nothing newer was written after it. */
function failedAfter(job: JobSnapshot | null, writtenAt: number | null): job is JobSnapshot {
  if (job === null || (job.state !== "failed" && job.state !== "canceled")) return false;
  return writtenAt === null || (job.finishedAt ?? 0) >= writtenAt;
}

/**
 * Where the video's transcript stands. A transcription asked for again that did not finish (a
 * retry to tell voices apart that ran into 欠费, say) leaves the earlier transcript exactly as it
 * was: the video is still `ready`, to read, search and write notes from, and `retryFailed` says
 * why the new attempt failed. Only a video with no transcript at all is `failed`.
 */
export function transcriptState(input: VideoStatusInput): TranscriptState {
  const job = input.transcribeJob;
  if (job?.state === "queued") return { state: "queued", position: input.queuePosition };
  if (job?.state === "running") {
    const progress = clampProgress(job.progress);
    if (job.stage === "transcribing") return { state: "transcribing", progress };
    // How much of the audio is in, when the source said how big it is. A download that cannot
    // tell (a stream, the audio kept from before) stays at 0: no measurement, so none is shown.
    return progress > 0 ? { state: "fetching", progress } : { state: "fetching" };
  }
  if (failedAfter(job, input.transcript?.updatedAt ?? null)) {
    const error = jobError(job);
    return input.transcript !== null
      ? { state: "ready", retryFailed: error }
      : { state: "failed", error };
  }
  if (input.transcript !== null) return { state: "ready" };
  // A video always has a transcript or a transcribe job; this only guards against a broken row.
  return { state: "failed", error: { code: "internal", detail: null } };
}

export function notesState(input: VideoStatusInput): NotesState {
  const job = input.notesJob;
  if (job?.state === "queued") return { state: "queued" };
  if (job?.state === "running") {
    return { state: "generating", progress: clampProgress(job.progress) };
  }
  if (failedAfter(job, input.notes?.updatedAt ?? null)) {
    return { state: "failed", error: jobError(job) };
  }
  if (input.notes !== null) {
    return {
      state: "ready",
      edited: input.notes.edited,
      stale:
        input.transcript !== null && input.notes.transcriptRevision !== input.transcript.revision,
    };
  }
  if (transcriptState(input).state !== "ready") return { state: "waiting" };
  if (!input.hasLlm) return { state: "unconfigured" };
  // The transcript finished before an LLM was configured, so nothing was queued yet.
  return { state: "none" };
}
