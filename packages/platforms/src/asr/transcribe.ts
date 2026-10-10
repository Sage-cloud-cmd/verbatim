import type { SegmentInput } from "@verbatim/contract";
import type { Credentials, Progress, Recognized, SpeakersLater } from "@verbatim/core";
import { classifyProblem, HttpFailure, providerFailure, throwIfAborted } from "../failures";
import { type PlannedChunk, planChunks } from "../media/chunks";
import { detectSilences, extractMp3, extractPcm, type MediaTools } from "../media/tools";
import { wavFromPcm } from "../media/wav";
import { type CallPolicy, type Fetch, sleep, TRANSCRIBE_POLICY } from "../net/http";
import { Gate, runPool } from "../pool";
import { openAiBase, providerLabel } from "../providers/endpoints";
import { type ChunkWords, DASHSCOPE_MAX_CHUNK_MS, transcribeDashscopeChunk } from "./dashscope";
import { DIARIZE_MAX_MS, diarizeDashscope, diarizeFailureReason } from "./diarize";
import { OPENAI_MAX_CHUNK_MS, OPENAI_MAX_LANES, transcribeWav } from "./openai";
import { sentencesFromWords, splitTimedText, type Word } from "./sentences";
import { assignSpeakers, type Turn } from "./speakers";

export type TranscribeContext = {
  fetch: Fetch;
  userAgent: string;
  tools: MediaTools;
  /** Most chunks recognised side by side; an engine may keep to fewer. */
  concurrency: number;
  /** Multiplies the diarization job's pauses (status checks, retries); tests shrink it. */
  diarizeTimeScale?: number;
  /**
   * Multiplies the pauses between attempts at a chunk: the short ones after a failed request and
   * the long ones after "too many requests". Tests shrink it.
   */
  retryTimeScale?: number;
};

/** The chunk policy with its pauses between attempts scaled by `ctx.retryTimeScale`. */
function chunkPolicy(ctx: TranscribeContext): CallPolicy {
  const scale = ctx.retryTimeScale ?? 1;
  if (scale === 1) return TRANSCRIBE_POLICY;
  return { ...TRANSCRIBE_POLICY, delaysMs: TRANSCRIBE_POLICY.delaysMs.map((ms) => ms * scale) };
}

/**
 * A recognizer seen from the chunk loop: how long a chunk may be, how many run side by side, what
 * one chunk yields and, for word-timed engines that can tell voices apart, the whole-audio job
 * that says who speaks when.
 */
type Engine =
  | {
      kind: "words";
      maxChunkMs: number;
      lanes: number;
      run: (chunk: PlannedChunk, signal: AbortSignal) => Promise<ChunkWords>;
      diarize: ((signal: AbortSignal) => Promise<Turn[]>) | null;
    }
  | {
      kind: "text";
      maxChunkMs: number;
      lanes: number;
      run: (chunk: PlannedChunk, signal: AbortSignal) => Promise<SegmentInput[]>;
    };

function engineFor(
  ctx: TranscribeContext,
  audio: { path: string; durationMs: number },
  credentials: Credentials,
): Engine {
  const http = { fetch: ctx.fetch, userAgent: ctx.userAgent };
  const policy = chunkPolicy(ctx);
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
      lanes: ctx.concurrency,
      run: async (chunk, signal) => {
        const mp3 = await extractMp3(ctx.tools, audio.path, chunk, signal);
        return transcribeDashscopeChunk(http, credentials, mp3, chunk, policy, signal);
      },
      diarize: audio.durationMs <= DIARIZE_MAX_MS ? diarize : null,
    };
  }
  const base = openAiBase(credentials, "asr");
  return {
    kind: "text",
    maxChunkMs: OPENAI_MAX_CHUNK_MS,
    lanes: Math.min(ctx.concurrency, OPENAI_MAX_LANES),
    run: async (chunk, signal) => {
      const pcm = await extractPcm(ctx.tools, audio.path, chunk, signal);
      const text = await transcribeWav(http, base, credentials, wavFromPcm(pcm), policy, signal);
      return splitTimedText(text, chunk.startMs, chunk.endMs);
    },
  };
}

type Diarized = { turns: Turn[] } | { error: unknown };

type Beside = {
  /** Never rejects: the turns, or why there are none. */
  settled: Promise<Diarized>;
  /** What `settled` resolved with, or null while the job is still running. */
  outcome: () => Diarized | null;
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
  let outcome: Diarized | null = null;
  const settled = diarize(controller.signal)
    .then(
      (turns): Diarized => ({ turns }),
      (error: unknown): Diarized => ({ error }),
    )
    .then((result) => {
      signal.removeEventListener("abort", onAbort);
      outcome = result;
      return result;
    });
  return {
    settled,
    outcome: () => outcome,
    stop: () => {
      controller.abort();
      return settled;
    },
  };
}

/**
 * The speaker turns, or none: diarization never fails a transcript. A failure leaves one log line
 * with kinds and codes, never a key or a link.
 */
function turnsOf(outcome: Diarized): Turn[] {
  if ("turns" in outcome) return outcome.turns;
  console.warn(`说话人分离没有完成，本次转写不区分说话人：${diarizeFailureReason(outcome.error)}`);
  return [];
}

/**
 * The speakers for a text that did not wait for them: the same words, cut into sentences again
 * once the turns are in. Nothing to add when fewer than two voices come out of it, or when the
 * wait was called off (by `cancel`, or by the job's own signal).
 */
function speakersLater(beside: Beside, words: readonly Word[], signal: AbortSignal): SpeakersLater {
  let cancelled = false;
  const ready = beside.settled.then((outcome) => {
    if (cancelled || signal.aborted) return null;
    const assigned = assignSpeakers(words, turnsOf(outcome));
    return assigned.some((word) => word.speaker !== undefined)
      ? sentencesFromWords(assigned)
      : null;
  });
  return {
    ready,
    cancel: () => {
      cancelled = true;
      void beside.stop();
    },
  };
}

/** Pauses before a chunk is tried again after the provider said "too many requests". */
const THROTTLE_WAITS_MS: readonly number[] = [10_000, 20_000, 40_000];

/** 429 that is about pace, not about money (`classifyProblem` tells an empty balance apart). */
function isThrottled(error: unknown): boolean {
  if (!(error instanceof HttpFailure)) return false;
  const problem = error.problem;
  return (
    problem.kind === "status" && problem.status === 429 && classifyProblem(problem) === "transient"
  );
}

/**
 * One log line when chunks came back without words (intro music, applause, a long pause): how
 * many, of how many. Nothing about the audio or its text.
 */
function noteEmptyChunks(label: string, found: readonly (readonly unknown[])[]): void {
  const empty = found.filter((chunk) => chunk.length === 0).length;
  if (empty === 0) return;
  console.warn(`${label}有 ${empty} 段没有识别出文字（共 ${found.length} 段），按没有人说话处理`);
}

/**
 * Cuts the normalised audio at silences, recognises the chunks side by side and returns sentences
 * in order. Only chunks that are dead silence throughout are never sent: what is merely quiet may
 * be speech (see `Silences`). A provider that says "too many requests" is given time and half the
 * lanes instead of failing the transcript: the chunks already recognised were paid for.
 *
 * A chunk the recognizer finds no words in is an empty chunk, not a failure: sound is not always
 * speech. Only when no chunk has words is there no transcript: no segments come back (the worker
 * says so), unless 百炼 refused a chunk outright, which then is the failure, since that answer
 * is also how it turns down a request that is wrong in itself.
 *
 * For 百炼, speakers are told apart by a whole-audio job that runs alongside and usually takes
 * longer than the text (measured: a 12-minute video's text in under a minute, its speakers in
 * almost three). The text does not wait for it: if the job is done when the chunks are, the
 * sentences carry speakers; if not, they come back without and `speakers` delivers them later.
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
  const width = Math.max(1, engine.lanes);
  // Every request goes through the gate, the retries too: once the provider has said "too many",
  // half as many are in flight, whichever chunks they belong to.
  const gate = new Gate(width);
  const runAll = <R>(run: (chunk: PlannedChunk, signal: AbortSignal) => Promise<R>) =>
    runPool(
      chunks,
      () => width,
      signal,
      async (chunk, _, chunkSignal) => {
        for (let attempt = 0; ; attempt++) {
          let wait: number;
          await gate.enter(chunkSignal);
          try {
            const found = await run(chunk, chunkSignal);
            done++;
            onProgress(Math.min(99, Math.floor((done * 100) / chunks.length)));
            return found;
          } catch (error) {
            const next = THROTTLE_WAITS_MS[attempt];
            if (next === undefined || !isThrottled(error)) throw error;
            gate.limit = Math.max(1, Math.floor(gate.limit / 2));
            wait = next;
          } finally {
            gate.leave();
          }
          await sleep(wait * (ctx.retryTimeScale ?? 1), chunkSignal);
        }
      },
    );
  const beside =
    engine.kind === "words" && engine.diarize !== null ? startBeside(engine.diarize, signal) : null;
  try {
    if (engine.kind === "words") {
      const found = await runAll(engine.run);
      throwIfAborted(signal);
      const perChunk = found.map((chunk) => chunk.words);
      const words = perChunk.flat();
      noteEmptyChunks(label, perChunk);
      const outcome = beside?.outcome() ?? null;
      if (words.length === 0) {
        const refused = found.find((chunk) => chunk.refused !== null)?.refused;
        if (refused) throw refused;
        // Nothing for speakers to be added to.
        await beside?.stop();
      } else if (beside !== null && outcome === null) {
        result.segments = sentencesFromWords(words);
        result.speakers = speakersLater(beside, words, signal);
      } else {
        const turns = outcome === null ? [] : turnsOf(outcome);
        result.segments = sentencesFromWords(assignSpeakers(words, turns));
      }
    } else {
      const found = await runAll(engine.run);
      noteEmptyChunks(label, found);
      result.segments = found.flat();
    }
  } catch (error) {
    await beside?.stop();
    throw providerFailure("asr", label, error);
  }
  onProgress(100);
  return result;
}
