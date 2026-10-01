import type { SegmentInput } from "@verbatim/contract";
import type { Credentials, Progress, Recognized } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { providerFailure, throwIfAborted } from "../failures";
import { type PlannedChunk, planChunks } from "../media/chunks";
import { detectSilences, extractMp3, extractPcm, type MediaTools } from "../media/tools";
import { wavFromPcm } from "../media/wav";
import { type Fetch, TRANSCRIBE_POLICY } from "../net/http";
import { runPool } from "../pool";
import { openAiBase, providerLabel } from "../providers/endpoints";
import { DASHSCOPE_MAX_CHUNK_MS, transcribeDashscopeChunk } from "./dashscope";
import { DIARIZE_MAX_MS, diarizeDashscope, diarizeFailureReason } from "./diarize";
import { OPENAI_MAX_CHUNK_MS, transcribeWav } from "./openai";
import { sentencesFromWords, splitTimedText, type Word } from "./sentences";
import { assignSpeakers, type Turn } from "./speakers";

export type TranscribeContext = {
  fetch: Fetch;
  userAgent: string;
  tools: MediaTools;
  concurrency: number;
  /** Multiplies the diarization job's pauses (status checks, retries); tests shrink it. */
  diarizeTimeScale?: number;
};

/**
 * A recognizer seen from the chunk loop: how long a chunk may be, what one chunk yields and, for
 * word-timed engines that can tell voices apart, the whole-audio job that says who speaks when.
 */
type Engine =
  | {
      kind: "words";
      maxChunkMs: number;
      run: (chunk: PlannedChunk, signal: AbortSignal) => Promise<Word[]>;
      diarize: ((signal: AbortSignal) => Promise<Turn[]>) | null;
    }
  | {
      kind: "text";
      maxChunkMs: number;
      run: (chunk: PlannedChunk, signal: AbortSignal) => Promise<SegmentInput[]>;
    };

function engineFor(
  ctx: TranscribeContext,
  audio: { path: string; durationMs: number },
  credentials: Credentials,
): Engine {
  const http = { fetch: ctx.fetch, userAgent: ctx.userAgent };
  if (credentials.provider === "dashscope") {
    const diarize = (signal: AbortSignal) =>
      diarizeDashscope(
        { ...http, timeScale: ctx.diarizeTimeScale },
        credentials,
        audio.path,
        signal,
      );
    return {
      kind: "words",
      maxChunkMs: DASHSCOPE_MAX_CHUNK_MS,
      run: async (chunk, signal) => {
        const mp3 = await extractMp3(ctx.tools, audio.path, chunk, signal);
        return transcribeDashscopeChunk(http, credentials, mp3, chunk, TRANSCRIBE_POLICY, signal);
      },
      diarize: audio.durationMs <= DIARIZE_MAX_MS ? diarize : null,
    };
  }
  const base = openAiBase(credentials, "asr");
  return {
    kind: "text",
    maxChunkMs: OPENAI_MAX_CHUNK_MS,
    run: async (chunk, signal) => {
      const pcm = await extractPcm(ctx.tools, audio.path, chunk, signal);
      const text = await transcribeWav(
        http,
        base,
        credentials,
        wavFromPcm(pcm),
        TRANSCRIBE_POLICY,
        signal,
      );
      return splitTimedText(text, chunk.startMs, chunk.endMs);
    },
  };
}

type Beside = {
  /** Never rejects: the turns, or why there are none. */
  settled: Promise<{ turns: Turn[] } | { error: unknown }>;
  /** Aborts the job if it is still running and waits until it has let go of the audio. */
  stop: () => Promise<unknown>;
};

/** Starts diarization next to chunk recognition, under its own signal tied to the job's. */
function startBeside(
  diarize: (signal: AbortSignal) => Promise<Turn[]>,
  signal: AbortSignal,
): Beside {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal.reason);
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  const settled = diarize(controller.signal)
    .then(
      (turns) => ({ turns }),
      (error: unknown) => ({ error }),
    )
    .finally(() => signal.removeEventListener("abort", onAbort));
  return {
    settled,
    stop: () => {
      controller.abort();
      return settled;
    },
  };
}

/**
 * The speaker turns, or none: diarization never fails a transcript. Only the job's own abort
 * passes through; anything else leaves one log line with kinds and codes, never a key or a link.
 */
async function turnsOrNone(beside: Beside, signal: AbortSignal): Promise<Turn[]> {
  const outcome = await beside.settled;
  throwIfAborted(signal);
  if ("turns" in outcome) return outcome.turns;
  console.warn(`说话人分离没有完成，本次转写不区分说话人：${diarizeFailureReason(outcome.error)}`);
  return [];
}

/**
 * Cuts the normalised audio at silences, recognises the chunks concurrently and returns
 * sentences in order. Chunks that are silence throughout are never sent. For 百炼, speakers are
 * told apart by a whole-audio job that runs alongside; chunks drive progress up to 99 and the
 * last percent waits for that job.
 */
export async function transcribe(
  ctx: TranscribeContext,
  audio: { path: string; durationMs: number },
  credentials: Credentials,
  signal: AbortSignal,
  onProgress: Progress,
): Promise<Recognized> {
  throwIfAborted(signal);
  const engine = engineFor(ctx, audio, credentials);
  const label = providerLabel(credentials);
  const result: Recognized = {
    segments: [],
    language: null,
    engine: `${credentials.provider}/${credentials.model}`,
  };
  const silences = await detectSilences(ctx.tools, audio.path, audio.durationMs, signal);
  const chunks = planChunks(audio.durationMs, silences, engine.maxChunkMs);
  if (chunks.length === 0) return result;
  throwIfAborted(signal);
  onProgress(0);
  let done = 0;
  const runAll = <R>(run: (chunk: PlannedChunk, signal: AbortSignal) => Promise<R>) =>
    runPool(
      chunks,
      () => ctx.concurrency,
      signal,
      async (chunk, _, chunkSignal) => {
        const found = await run(chunk, chunkSignal);
        done++;
        onProgress(Math.min(99, Math.floor((done * 100) / chunks.length)));
        return found;
      },
    );
  const beside =
    engine.kind === "words" && engine.diarize !== null ? startBeside(engine.diarize, signal) : null;
  try {
    if (engine.kind === "words") {
      const words = (await runAll(engine.run)).flat();
      const turns = beside === null ? [] : await turnsOrNone(beside, signal);
      result.segments = sentencesFromWords(assignSpeakers(words, turns));
    } else {
      result.segments = (await runAll(engine.run)).flat();
      const speechMs = chunks.reduce((sum, chunk) => sum + chunk.speechMs, 0);
      if (result.segments.length === 0 && speechMs > 5_000) {
        throw new JobFailure("asr_failed", `${label}没有返回任何文字`);
      }
    }
  } catch (error) {
    await beside?.stop();
    throw providerFailure("asr", label, error);
  }
  onProgress(100);
  return result;
}
