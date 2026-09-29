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
import { OPENAI_MAX_CHUNK_MS, transcribeWav } from "./openai";
import { sentencesFromWords, splitTimedText, type Word } from "./sentences";

export type TranscribeContext = {
  fetch: Fetch;
  userAgent: string;
  tools: MediaTools;
  concurrency: number;
};

/** A recognizer seen from the chunk loop: how long a chunk may be, and what one chunk yields. */
type Engine =
  | {
      kind: "words";
      maxChunkMs: number;
      run: (chunk: PlannedChunk, signal: AbortSignal) => Promise<Word[]>;
    }
  | {
      kind: "text";
      maxChunkMs: number;
      run: (chunk: PlannedChunk, signal: AbortSignal) => Promise<SegmentInput[]>;
    };

function engineFor(ctx: TranscribeContext, audioPath: string, credentials: Credentials): Engine {
  const http = { fetch: ctx.fetch, userAgent: ctx.userAgent };
  if (credentials.provider === "dashscope") {
    return {
      kind: "words",
      maxChunkMs: DASHSCOPE_MAX_CHUNK_MS,
      run: async (chunk, signal) => {
        const mp3 = await extractMp3(ctx.tools, audioPath, chunk, signal);
        return transcribeDashscopeChunk(http, credentials, mp3, chunk, TRANSCRIBE_POLICY, signal);
      },
    };
  }
  const base = openAiBase(credentials, "asr");
  return {
    kind: "text",
    maxChunkMs: OPENAI_MAX_CHUNK_MS,
    run: async (chunk, signal) => {
      const pcm = await extractPcm(ctx.tools, audioPath, chunk, signal);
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

/**
 * Cuts the normalised audio at silences, recognises the chunks concurrently and returns
 * sentences in order. Chunks that are silence throughout are never sent.
 */
export async function transcribe(
  ctx: TranscribeContext,
  audio: { path: string; durationMs: number },
  credentials: Credentials,
  signal: AbortSignal,
  onProgress: Progress,
): Promise<Recognized> {
  throwIfAborted(signal);
  const engine = engineFor(ctx, audio.path, credentials);
  const label = providerLabel(credentials);
  const result: Recognized = {
    segments: [],
    language: null,
    engine: `${credentials.provider}/${credentials.model}`,
  };
  const silences = await detectSilences(ctx.tools, audio.path, audio.durationMs, signal);
  const chunks = planChunks(audio.durationMs, silences, engine.maxChunkMs);
  if (chunks.length === 0) return result;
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
        onProgress(Math.floor((done * 100) / chunks.length));
        return found;
      },
    );
  try {
    if (engine.kind === "words") {
      result.segments = sentencesFromWords((await runAll(engine.run)).flat());
    } else {
      result.segments = (await runAll(engine.run)).flat();
      const speechMs = chunks.reduce((sum, chunk) => sum + chunk.speechMs, 0);
      if (result.segments.length === 0 && speechMs > 5_000) {
        throw new JobFailure("asr_failed", `${label}没有返回任何文字`);
      }
    }
  } catch (error) {
    throw providerFailure("asr", label, error);
  }
  return result;
}
