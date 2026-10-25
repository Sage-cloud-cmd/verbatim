import { mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Credentials, describeJobError, JobFailure } from "@verbatim/core";
import { clearSelfTest, type DataPaths, recordSelfTest, type SelfTestRecord } from "@verbatim/db";
import { createPlatforms } from "@verbatim/platforms";
import { mediaTools } from "./platforms";

/*
 * When the worker starts, it runs its own half of a transcription once, on a speech clip that
 * ships with the code: the clip is made into the job's audio (ffprobe, then ffmpeg to 16 kHz
 * mono MP3), its silences are found, the audio is cut into chunks and each chunk is read out as
 * the WAV a recognizer is sent. All of that is the real code of `packages/platforms`. Only the
 * recognizer is a stand-in in this process, which answers every chunk with a word: no request
 * leaves the machine, nobody's audio or key is used, nothing is paid for. A release whose ffmpeg
 * is missing, too old for the filters, or cannot write its scratch space shows up here, at once,
 * instead of in the first person's failed transcription. How it went is kept for `/api/health`.
 */

/** The clip packages/platforms sends to test a provider's key: a few seconds of a person talking. */
export function bundledClip(): string {
  return fileURLToPath(
    new URL("./providers/probe-speech.wav", import.meta.resolve("@verbatim/platforms")),
  );
}

/** A recognizer's key and model that mean nothing anywhere: the stand-in never checks them. */
const STAND_IN: Credentials = {
  provider: "siliconflow",
  baseUrl: null,
  model: "self-test",
  apiKey: "self-test-no-key",
};

/** What the stand-in was sent: one WAV per chunk, and how long each is by its own header. */
type Heard = { wav: boolean; ms: number }[];

/** The length of a canonical PCM WAV (as `wavFromPcm` writes it), or null for anything else. */
function wavMs(bytes: Uint8Array): number | null {
  if (bytes.byteLength < 44) return null;
  const text = (at: number) => new TextDecoder().decode(bytes.subarray(at, at + 4));
  if (text(0) !== "RIFF" || text(8) !== "WAVE" || text(36) !== "data") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byteRate = view.getUint32(28, true);
  return byteRate > 0 ? (view.getUint32(40, true) * 1000) / byteRate : null;
}

/**
 * The recognizer's side of the conversation, without a network: a speech request is answered
 * with a word, anything else is refused. The real `fetch` is never reached from here.
 */
function standIn(heard: Heard): typeof fetch {
  const answer = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const file = init?.body instanceof FormData ? init.body.get("file") : null;
    if (
      init?.method !== "POST" ||
      !url.endsWith("/audio/transcriptions") ||
      !(file instanceof Blob)
    ) {
      return answer(404, { error: { code: "self_test_unexpected" } });
    }
    const ms = wavMs(new Uint8Array(await file.arrayBuffer()));
    heard.push({ wav: ms !== null, ms: ms ?? 0 });
    return answer(200, { text: "自检。" });
  }) as typeof fetch;
}

export type SelfTestOptions = {
  ffmpegPath: string;
  ffprobePath: string;
  /** Scratch space; emptied before and removed after. */
  workDir: string;
  /** Default: `bundledClip()`. */
  clipPath?: string;
  /** Default 60 s; the whole test takes about a second. */
  timeoutMs?: number;
  signal?: AbortSignal;
  now?: () => number;
};

/** Runs the self-test and says how it went; never throws. */
export async function selfTest(options: SelfTestOptions): Promise<SelfTestRecord> {
  const at = (options.now ?? Date.now)();
  const started = performance.now();
  const timeoutMs = options.timeoutMs ?? 60_000;
  const result = (detail: string | null): SelfTestRecord => ({
    ok: detail === null,
    at,
    ms: Math.round(performance.now() - started),
    detail,
  });
  const heard: Heard = [];
  const platforms = createPlatforms({
    ffmpegPath: options.ffmpegPath,
    ffprobePath: options.ffprobePath,
    asrConcurrency: 1,
    fetch: standIn(heard),
  });
  const timer = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([timer, options.signal]) : timer;
  let step = "把录音转成任务用的音频";
  try {
    const clip = options.clipPath ?? bundledClip();
    rmSync(options.workDir, { recursive: true, force: true });
    mkdirSync(options.workDir, { recursive: true });
    const media = await platforms.fetchMedia(
      { kind: "file", path: clip, filename: basename(clip) },
      options.workDir,
      signal,
      () => {},
    );
    if (media.durationMs < 1_000) return result(`${step}：转出来只有 ${media.durationMs} 毫秒`);
    step = "找静音、切块、读出每一块";
    const recognized = await platforms.transcribe(
      { path: media.audioPath, durationMs: media.durationMs, speakers: false },
      STAND_IN,
      signal,
      () => {},
    );
    if (heard.some((chunk) => !chunk.wav)) return result(`${step}：切出来的块不是 WAV`);
    // Speech throughout: the chunks sent hold most of it (dead silence alone is left out).
    const heardMs = heard.reduce((sum, chunk) => sum + chunk.ms, 0);
    if (heardMs < media.durationMs / 2) {
      return result(`${step}：${media.durationMs} 毫秒的录音只切出 ${Math.round(heardMs)} 毫秒`);
    }
    if (recognized.segments.length === 0) return result(`${step}：识别结果没有变成句子`);
    return result(null);
  } catch (error) {
    if (timer.aborted) return result(`${step}：超过 ${Math.round(timeoutMs / 1000)} 秒还没做完`);
    if (error instanceof JobFailure) {
      return result(`${step}：${error.detail ?? describeJobError(error.code)}`);
    }
    return result(`${step}：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    rmSync(options.workDir, { recursive: true, force: true });
  }
}

/**
 * The start-up self-test as the worker runs it: beside the queue, which it never holds up, and
 * recorded for `/api/health` with a line in the log. With the offline fakes there is nothing of
 * ours to test: an earlier result is removed instead, so it does not speak for this worker.
 */
export async function startUpSelfTest(deps: {
  paths: DataPaths;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  log?: (message: string) => void;
}): Promise<SelfTestRecord | null> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((message: string) => console.log(message));
  if (env.VERBATIM_FAKE_PLATFORMS === "1") {
    clearSelfTest(deps.paths);
    return null;
  }
  const outcome = await selfTest({
    ...mediaTools(env),
    workDir: join(deps.paths.work, `self-test-${process.pid}`),
    signal: deps.signal,
  });
  if (deps.signal?.aborted) return null;
  try {
    recordSelfTest(deps.paths, outcome);
  } catch (error) {
    log(`self-test result not saved: ${(error as Error)?.message ?? error}`);
  }
  log(
    outcome.ok
      ? `self-test passed in ${outcome.ms} ms`
      : `self-test FAILED after ${outcome.ms} ms: ${outcome.detail}`,
  );
  return outcome;
}
