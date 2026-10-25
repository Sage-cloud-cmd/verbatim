import type { Credentials } from "@verbatim/core";
import { classifyProblem, HttpFailure, invalidResponse, safeCode } from "../failures";
import { type CallPolicy, callProvider, isRecord, parseJson, sleep } from "../net/http";
import { aliyunUrl, authHeaders, DASHSCOPE_BASE, type DashscopeContext, upload } from "./dashscope";
import type { Turn } from "./speakers";

/**
 * 百炼's asynchronous file transcription, used only for who speaks when: its sentences carry a
 * `speaker_id` once diarization is on. Same key as the synchronous model, billed on its own.
 */
export const DASHSCOPE_DIARIZE_MODEL = "qwen-audio-3.1-asr-flash-filetrans";

/**
 * The file-transcription model of the same family and version as the person's recognizer
 * (`qwen-audio-3.1-asr-flash` → `qwen-audio-3.1-asr-flash-filetrans`, a dated snapshot without its
 * date), so a newer recognizer brings its own diarization along. Anything else gets the default.
 */
export function diarizeModelFor(recognizer: string): string {
  const family = /^(.+-asr-flash)(?:-\d{4}-\d{2}-\d{2})?$/.exec(recognizer)?.[1];
  return family ? `${family}-filetrans` : DASHSCOPE_DIARIZE_MODEL;
}

/**
 * Longer audio is not diarized: 百炼 advises at most 2 hours with diarization on, past which jobs
 * tend to fail or time out, and the transcript would wait for that.
 */
export const DIARIZE_MAX_MS = 2 * 60 * 60 * 1000;

/**
 * Pauses before each status check; the last one repeats. A check is one small request, and the
 * speakers reach the page as late as the check that finds them done.
 */
const DIARIZE_POLL_MS: readonly number[] = [2_000, 3_000];

/** How long a submitted job is waited for before it is given up. */
const JOB_DEADLINE_MS = 30 * 60 * 1000;

/**
 * The whole file (≈ 58 MB for 2 hours at 64 kbps) goes up in one request, and response headers
 * only come once it is sent, so the header wait bounds the upload: 10 minutes, ≥ 100 KB/s.
 */
const UPLOAD_POLICY: CallPolicy = {
  attempts: 3,
  delaysMs: [2_000, 4_000],
  headersMs: 600_000,
  idleMs: 60_000,
  deadline: () => Date.now() + 900_000,
  maxBytes: 1024 * 1024,
};

/** Submitting a job and checking on it: small JSON answers. */
const TASK_POLICY: CallPolicy = {
  attempts: 3,
  delaysMs: [2_000, 4_000],
  headersMs: 30_000,
  idleMs: 30_000,
  deadline: () => Date.now() + 60_000,
  maxBytes: 1024 * 1024,
};

/** The result file lists every sentence and word: a few MB for 2 hours of speech. */
const RESULT_POLICY: CallPolicy = {
  attempts: 3,
  delaysMs: [2_000, 4_000],
  headersMs: 60_000,
  idleMs: 60_000,
  deadline: () => Date.now() + 300_000,
  maxBytes: 32 * 1024 * 1024,
};

/** Task statuses that mean "not done yet"; any other status that is not success is a failure. */
const IN_PROGRESS = new Set(["PENDING", "RUNNING", "SUSPENDED"]);

export type DiarizeContext = DashscopeContext & {
  /** Multiplies every pause (between status checks and between attempts); tests shrink it. */
  timeScale?: number;
};

/** `policy` with its pauses between attempts scaled by `ctx.timeScale`. */
function paced(ctx: DiarizeContext, policy: CallPolicy): CallPolicy {
  const scale = ctx.timeScale ?? 1;
  return scale === 1 ? policy : { ...policy, delaysMs: policy.delaysMs.map((ms) => ms * scale) };
}

/**
 * A job 百炼 accepted and then did not finish. `status` and `code` are kept only when they look
 * like codes (see `safeCode`); the provider's message is never kept.
 */
export class DiarizeJobFailure extends Error {
  constructor(
    readonly status: string | null,
    readonly code: string | null,
  ) {
    super(`diarization job ${status ?? "?"}${code ? ` (${code})` : ""}`);
    this.name = "DiarizeJobFailure";
  }
}

/** The four steps of a diarization, as the server log names them. */
type DiarizeStep = "upload" | "submit" | "wait" | "result";

/** Which step a diarization failed at, around what went wrong there. */
export class DiarizeStepFailure extends Error {
  constructor(
    readonly step: DiarizeStep,
    readonly reason: unknown,
  ) {
    super(`diarization failed at ${step}`);
    this.name = "DiarizeStepFailure";
  }
}

/** Runs one step; a failure is tagged with the step unless the job was aborted. */
async function step<T>(name: DiarizeStep, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (signal.aborted) throw error;
    throw new DiarizeStepFailure(name, error);
  }
}

function output(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload) || !isRecord(payload.output)) throw invalidResponse();
  return payload.output;
}

async function submit(
  ctx: DiarizeContext,
  credentials: Credentials,
  resource: string,
  signal: AbortSignal,
): Promise<string> {
  const body = JSON.stringify({
    model: diarizeModelFor(credentials.model),
    input: { file_urls: [resource] },
    parameters: { channel_id: [0], diarization_enabled: true },
  });
  const payload = parseJson(
    await callProvider({
      fetch: ctx.fetch,
      url: `${DASHSCOPE_BASE}/api/v1/services/audio/asr/transcription`,
      init: {
        method: "POST",
        body,
        headers: {
          ...authHeaders(ctx, credentials),
          "Content-Type": "application/json",
          "X-DashScope-Async": "enable",
          "X-DashScope-OssResourceResolve": "enable",
        },
      },
      policy: paced(ctx, TASK_POLICY),
      signal,
      secret: credentials.apiKey,
    }),
  );
  const id = output(payload).task_id;
  // The id goes into a URL path that carries the key: nothing but an id-shaped token.
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw invalidResponse();
  return id;
}

/** The signed result link from a finished job: `output.results[0]` (or a lone `output.result`). */
function resultUrl(done: Record<string, unknown>, secret: string): string {
  const first = Array.isArray(done.results) ? done.results[0] : done.result;
  if (!isRecord(first)) throw invalidResponse();
  const status = first.subtask_status;
  if (status !== undefined && status !== "SUCCEEDED") {
    throw new DiarizeJobFailure(safeCode(status, secret), safeCode(first.code, secret));
  }
  return aliyunUrl(first.transcription_url, { query: true });
}

/** Checks on the job with growing pauses until it succeeds, fails or outlasts `JOB_DEADLINE_MS`. */
async function waitForResult(
  ctx: DiarizeContext,
  credentials: Credentials,
  taskId: string,
  signal: AbortSignal,
): Promise<string> {
  const deadline = Date.now() + JOB_DEADLINE_MS;
  for (let n = 0; ; n++) {
    const pause =
      (DIARIZE_POLL_MS[Math.min(n, DIARIZE_POLL_MS.length - 1)] ?? 0) * (ctx.timeScale ?? 1);
    if (Date.now() + pause > deadline) throw new HttpFailure({ kind: "deadline" });
    await sleep(pause, signal);
    const done = output(
      parseJson(
        await callProvider({
          fetch: ctx.fetch,
          url: `${DASHSCOPE_BASE}/api/v1/tasks/${taskId}`,
          init: { headers: authHeaders(ctx, credentials) },
          policy: paced(ctx, TASK_POLICY),
          signal,
          secret: credentials.apiKey,
        }),
      ),
    );
    const status = done.task_status;
    if (status === "SUCCEEDED") return resultUrl(done, credentials.apiKey);
    if (typeof status === "string" && IN_PROGRESS.has(status)) continue;
    throw new DiarizeJobFailure(
      safeCode(status, credentials.apiKey),
      safeCode(done.code, credentials.apiKey),
    );
  }
}

/**
 * Speaker turns from a result file: every sentence with times (ms) and a whole-number
 * `speaker_id`. Sentences without a speaker are skipped; a file without `transcripts` is broken.
 */
export function turnsFromResult(payload: unknown): Turn[] {
  if (!isRecord(payload) || !Array.isArray(payload.transcripts)) throw invalidResponse();
  const turns: Turn[] = [];
  for (const transcript of payload.transcripts) {
    if (!isRecord(transcript) || !Array.isArray(transcript.sentences)) throw invalidResponse();
    for (const sentence of transcript.sentences) {
      if (!isRecord(sentence)) continue;
      const { begin_time: begin, end_time: end, speaker_id: speaker } = sentence;
      if (typeof begin !== "number" || typeof end !== "number" || !(0 <= begin && begin <= end)) {
        continue;
      }
      if (typeof speaker !== "number" || !Number.isInteger(speaker) || speaker < 0) continue;
      turns.push({ startMs: Math.round(begin), endMs: Math.round(end), speaker });
    }
  }
  return turns;
}

/**
 * Who speaks when in the audio at `audioPath` (16 kHz mono MP3): upload for the diarization
 * model, submit, wait, read the result. The key goes only to `DASHSCOPE_BASE`; the result link is
 * signed and fetched bare, and only after it proves to be https on `*.aliyuncs.com`. Neither the
 * link nor the provider's messages reach an error.
 */
export async function diarizeDashscope(
  ctx: DiarizeContext,
  credentials: Credentials,
  audioPath: string,
  signal: AbortSignal,
): Promise<Turn[]> {
  // Read whole, like the chunks: a streamed form body is one more thing OSS could stall on, and
  // two hours of 16 kHz mono MP3 is a few tens of MB.
  const audio = new Uint8Array(await Bun.file(audioPath).arrayBuffer());
  const resource = await step("upload", signal, () =>
    upload(
      ctx,
      credentials,
      diarizeModelFor(credentials.model),
      audio,
      "mp3",
      paced(ctx, UPLOAD_POLICY),
      signal,
    ),
  );
  const taskId = await step("submit", signal, () => submit(ctx, credentials, resource, signal));
  const url = await step("wait", signal, () => waitForResult(ctx, credentials, taskId, signal));
  return step("result", signal, async () =>
    turnsFromResult(
      parseJson(
        await callProvider({
          fetch: ctx.fetch,
          url,
          init: { headers: { "User-Agent": ctx.userAgent } },
          policy: paced(ctx, RESULT_POLICY),
          signal,
          secret: credentials.apiKey,
        }),
      ),
    ),
  );
}

/**
 * One line for the server log about why speakers were skipped: the step, then kinds and codes,
 * never text.
 */
export function diarizeFailureReason(error: unknown): string {
  if (error instanceof DiarizeStepFailure) {
    return `${error.step}: ${diarizeFailureReason(error.reason)}`;
  }
  if (error instanceof DiarizeJobFailure) return error.message;
  if (error instanceof HttpFailure) {
    const problem = error.problem;
    if (problem.kind === "status") {
      return `HTTP ${problem.status}${problem.code ? ` (${problem.code})` : ""}`;
    }
    return problem.kind;
  }
  return error instanceof Error ? error.name : "unknown";
}

/**
 * Why voices were not told apart after the pass failed, in a few plain words for the person who
 * asked for them (`Recognized.speakersMissing`): the kind of trouble, never the provider's own
 * words, a key or a link.
 */
export function speakersFailedBecause(error: unknown, label: string): string {
  const cause = error instanceof DiarizeStepFailure ? error.reason : error;
  const why = (what: string) => `说话人分离没有完成：${label}${what}`;
  if (cause instanceof DiarizeJobFailure) return why("的分离任务失败了");
  if (cause instanceof HttpFailure) {
    const problem = cause.problem;
    if (problem.kind === "timeout" || problem.kind === "deadline") return why("超时了");
    const kind = classifyProblem(problem);
    if (kind === "quota") return why("余额不足或欠费");
    if (kind === "auth") return why("拒绝了这个 Key，或没有开通分离用的模型");
  }
  return why("出错了");
}
