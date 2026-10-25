import { expect, test } from "bun:test";
import { type JobSnapshot, notesState, transcriptState, type VideoStatusInput } from "./status";

const job = (state: JobSnapshot["state"], extra: Partial<JobSnapshot> = {}): JobSnapshot => ({
  state,
  stage: null,
  progress: 0,
  errorCode: null,
  errorDetail: null,
  finishedAt: state === "failed" || state === "succeeded" ? 1_000 : null,
  ...extra,
});

const base: VideoStatusInput = {
  transcribeJob: null,
  queuePosition: null,
  transcript: null,
  notesJob: null,
  notes: null,
  hasLlm: true,
};
const ready = { transcript: { revision: 2, updatedAt: 500 } };

test("transcript state follows the latest job, then the stored transcript", () => {
  const cases: [Partial<VideoStatusInput>, unknown][] = [
    [
      { transcribeJob: job("queued"), queuePosition: 3 },
      { state: "queued", position: 3 },
    ],
    [{ transcribeJob: job("running", { stage: "fetching" }) }, { state: "fetching" }],
    // How much of the audio is in, once the download says; nothing measured is no number.
    [
      { transcribeJob: job("running", { stage: "fetching", progress: 37.4 }) },
      { state: "fetching", progress: 37 },
    ],
    [
      { transcribeJob: job("running", { stage: "transcribing", progress: 41.6 }) },
      { state: "transcribing", progress: 42 },
    ],
    [{ transcribeJob: job("succeeded"), ...ready }, { state: "ready" }],
    [{ ...ready }, { state: "ready" }],
    [
      { transcribeJob: job("failed", { errorCode: "asr_failed", errorDetail: "x" }) },
      { state: "failed", error: { code: "asr_failed", detail: "x" } },
    ],
    // A code this build does not know is reported as internal rather than breaking the contract.
    [
      { transcribeJob: job("failed", { errorCode: "gremlins" }) },
      { state: "failed", error: { code: "internal", detail: null } },
    ],
    // Subtitles written after a failed transcription make the transcript ready again.
    [
      {
        transcribeJob: job("failed", { finishedAt: 100 }),
        transcript: { revision: 1, updatedAt: 200 },
      },
      { state: "ready" },
    ],
    // Transcribing again failed: the earlier transcript is still there to read, with the reason.
    [
      {
        transcribeJob: job("failed", { errorCode: "asr_quota_exceeded", errorDetail: "欠费" }),
        ...ready,
      },
      { state: "ready", retryFailed: { code: "asr_quota_exceeded", detail: "欠费" } },
    ],
  ];
  for (const [input, expected] of cases) {
    expect(transcriptState({ ...base, ...input })).toEqual(expected as never);
  }
});

test("a failed attempt to transcribe again leaves the notes as they were, or still to be written", () => {
  const retryFailed = { transcribeJob: job("failed", { errorCode: "asr_failed" }), ...ready };
  expect(
    notesState({
      ...base,
      ...retryFailed,
      notes: { edited: false, transcriptRevision: 2, updatedAt: 400 },
    }),
  ).toEqual({ state: "ready", edited: false, stale: false });
  // No notes yet: they can be written from the transcript that is there.
  expect(notesState({ ...base, ...retryFailed })).toEqual({ state: "none" });
  expect(notesState({ ...base, ...retryFailed, hasLlm: false })).toEqual({
    state: "unconfigured",
  });
});

test("notes state covers waiting, unconfigured, none, queued, generating, ready, failed", () => {
  const cases: [Partial<VideoStatusInput>, unknown][] = [
    [{ transcribeJob: job("running") }, { state: "waiting" }],
    [{ ...ready, hasLlm: false }, { state: "unconfigured" }],
    [{ ...ready, notesJob: job("queued") }, { state: "queued" }],
    [
      { ...ready, notesJob: job("running", { progress: 30 }) },
      { state: "generating", progress: 30 },
    ],
    [
      { ...ready, notes: { edited: true, transcriptRevision: 1, updatedAt: 900 } },
      { state: "ready", edited: true, stale: true },
    ],
    [
      { ...ready, notes: { edited: false, transcriptRevision: 2, updatedAt: 900 } },
      { state: "ready", edited: false, stale: false },
    ],
    [
      { ...ready, notesJob: job("failed", { errorCode: "llm_quota_exceeded" }) },
      { state: "failed", error: { code: "llm_quota_exceeded", detail: null } },
    ],
    // Notes saved after a failed regeneration are what the person sees.
    [
      {
        ...ready,
        notesJob: job("failed", { finishedAt: 100 }),
        notes: { edited: true, transcriptRevision: 2, updatedAt: 200 },
      },
      { state: "ready", edited: true, stale: false },
    ],
  ];
  for (const [input, expected] of cases) {
    expect(notesState({ ...base, ...input })).toEqual(expected as never);
  }
  expect(notesState({ ...base, ...ready, hasLlm: true })).toEqual({ state: "none" });
});
