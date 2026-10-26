/**
 * Manual end-to-end run against the real services: a bilibili link → audio → recognition →
 * notes. Not part of `bun run check`: it needs the network and your own keys. Keys come from the
 * environment and are never printed.
 *
 *   SMOKE_ASR_PROVIDER=dashscope SMOKE_ASR_API_KEY=… \
 *   SMOKE_LLM_PROVIDER=siliconflow SMOKE_LLM_API_KEY=… SMOKE_LLM_MODEL=deepseek-ai/DeepSeek-V3 \
 *   bun packages/platforms/scripts/smoke.ts "https://www.bilibili.com/video/BV…"
 *
 * Providers: dashscope | siliconflow | openai_compatible, and for speech only also
 * volcengine_speech (火山引擎豆包语音) | elevenlabs, e.g.
 *
 *   SMOKE_ASR_PROVIDER=volcengine_speech SMOKE_ASR_API_KEY=… bun packages/platforms/scripts/smoke.ts …
 *   SMOKE_ASR_PROVIDER=elevenlabs SMOKE_ASR_API_KEY=… bun packages/platforms/scripts/smoke.ts …
 *   SMOKE_ASR_PROVIDER=openai_compatible SMOKE_ASR_BASE_URL=https://api.groq.com/openai/v1 \
 *   SMOKE_ASR_MODEL=whisper-large-v3-turbo SMOKE_ASR_API_KEY=… bun packages/platforms/scripts/smoke.ts …
 *
 * Optional: SMOKE_ASR_MODEL (each named provider has a default), SMOKE_ASR_BASE_URL /
 * SMOKE_LLM_BASE_URL (required for openai_compatible, ignored for the others), FFMPEG_PATH,
 * FFPROBE_PATH, SMOKE_KEEP=1 to keep the work directory. Without SMOKE_LLM_* notes are skipped.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderKind } from "@verbatim/contract";
import { type Credentials, formatTimestamp, JobFailure } from "@verbatim/core";
import { createPlatforms } from "../src/index";

const DEFAULT_ASR_MODEL: Record<ProviderKind, string | undefined> = {
  dashscope: "qwen-audio-3.1-asr-flash",
  siliconflow: "FunAudioLLM/SenseVoiceSmall",
  openai_compatible: undefined,
  volcengine_speech: "bigmodel-flash",
  elevenlabs: "scribe_v2",
};

function credentials(prefix: "SMOKE_ASR" | "SMOKE_LLM"): Credentials | null {
  const apiKey = process.env[`${prefix}_API_KEY`];
  if (!apiKey) return null;
  const provider = ProviderKind.parse(process.env[`${prefix}_PROVIDER`] ?? "dashscope");
  const fallback = prefix === "SMOKE_ASR" ? DEFAULT_ASR_MODEL[provider] : undefined;
  const model = process.env[`${prefix}_MODEL`] ?? fallback;
  if (!model) throw new Error(`${prefix}_MODEL is required for ${provider}`);
  // Only an OpenAI-compatible endpoint has an address; the others' are fixed, as when saved.
  const baseUrl =
    provider === "openai_compatible" ? (process.env[`${prefix}_BASE_URL`] ?? null) : null;
  return { provider, baseUrl, model, apiKey };
}

const link = process.argv[2];
const asr = credentials("SMOKE_ASR");
const llm = credentials("SMOKE_LLM");
if (!link || !asr) {
  console.error(
    "usage: SMOKE_ASR_PROVIDER=… SMOKE_ASR_API_KEY=… bun scripts/smoke.ts <bilibili url>",
  );
  process.exit(2);
}

const platforms = createPlatforms({
  ffmpegPath: process.env.FFMPEG_PATH ?? "ffmpeg",
  ffprobePath: process.env.FFPROBE_PATH ?? "ffprobe",
});
const signal = AbortSignal.timeout(30 * 60_000);
const step = (name: string) => console.log(`\n== ${name}`);
const workDir = await mkdtemp(join(tmpdir(), "verbatim-smoke-"));

try {
  step("recognize");
  const source = await platforms.recognize(link, signal);
  if (!source) throw new Error("not a recognised link");
  console.log(source);

  step("fetchMedia");
  let started = Date.now();
  const media = await platforms.fetchMedia({ kind: "source", source }, workDir, signal, () => {});
  console.log({
    title: media.title,
    duration: formatTimestamp(media.durationMs),
    seconds: (Date.now() - started) / 1000,
  });

  step(`testProvider asr (${asr.provider})`);
  console.log(await platforms.testProvider("asr_primary", asr, signal));

  step(`transcribe (${asr.provider}/${asr.model})`);
  started = Date.now();
  const recognized = await platforms.transcribe(
    { path: media.audioPath, durationMs: media.durationMs },
    asr,
    signal,
    (percent) => process.stdout.write(`\r${percent}%`),
  );
  console.log(
    `\n${recognized.segments.length} segments in ${(Date.now() - started) / 1000}s, engine ${recognized.engine}`,
  );
  for (const segment of recognized.segments.slice(0, 10)) {
    console.log(
      `[${formatTimestamp(segment.startMs)}–${formatTimestamp(segment.endMs)}] ${segment.text}`,
    );
  }
  if (recognized.speakers) {
    step("speakers");
    started = Date.now();
    const cut = await recognized.speakers.ready;
    const voices = new Set(cut?.map((segment) => segment.speaker));
    console.log(
      cut === null
        ? "none: one voice, or the pass failed (see the warning above)"
        : `${voices.size} speakers over ${cut.length} segments in ${(Date.now() - started) / 1000}s`,
    );
  }

  if (llm) {
    step(`testProvider llm (${llm.provider}/${llm.model})`);
    console.log(await platforms.testProvider("llm", llm, signal));
    step("writeNotes");
    started = Date.now();
    const notes = await platforms.writeNotes(
      {
        title: media.title ?? "未命名视频",
        platform: source.platform,
        sourceUrl: source.canonicalUrl,
        segments: recognized.segments,
      },
      llm,
      signal,
      (percent) => process.stdout.write(`\r${percent}%`),
    );
    console.log(
      `\nmodel ${notes.model}, ${notes.markdown.length} chars in ${(Date.now() - started) / 1000}s`,
    );
    console.log(notes.markdown.split("\n").slice(0, 40).join("\n"));
  } else {
    console.log("\n(no SMOKE_LLM_API_KEY: notes skipped)");
  }
} catch (error) {
  if (error instanceof JobFailure)
    console.error(`\nJobFailure ${error.code}: ${error.detail ?? ""}`);
  else console.error("\n", error);
  process.exitCode = 1;
} finally {
  if (process.env.SMOKE_KEEP === "1") console.log(`\nwork directory kept: ${workDir}`);
  else await rm(workDir, { recursive: true, force: true });
}
