import { rename, rm } from "node:fs/promises";
import { JobFailure } from "@verbatim/core";
import { abortFailure, throwIfAborted } from "../failures";
import { concatBytes } from "../net/http";
import { parseSilences, type Silences, type Span } from "./chunks";

export type MediaTools = { ffmpeg: string; ffprobe: string };

type RunResult = { code: number; stdout: Uint8Array; stderr: string };

class ToolError extends Error {}

async function readCapped(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  onOverflow: () => void,
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      onOverflow();
      continue;
    }
    parts.push(chunk);
  }
  return concatBytes(parts);
}

function spawn(cmd: string[]) {
  try {
    return Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  } catch {
    // Only the tool name: the command line holds file paths.
    throw new JobFailure("internal", `服务器缺少 ${cmd[0]?.split("/").at(-1) ?? "媒体工具"}`);
  }
}

/**
 * Runs ffmpeg or ffprobe with a wall-clock limit and the caller's signal. Output is capped so a
 * misbehaving tool cannot fill memory. Anything but exit code 0 throws a `ToolError`.
 */
async function run(
  cmd: string[],
  {
    timeoutMs,
    signal,
    maxStdout = 64 * 1024 * 1024,
  }: { timeoutMs: number; signal: AbortSignal; maxStdout?: number },
): Promise<RunResult> {
  throwIfAborted(signal);
  const proc = spawn(cmd);
  let failure: string | null = null;
  const kill = (why: string) => {
    failure ??= why;
    proc.kill("SIGKILL");
  };
  const timer = setTimeout(() => kill("timeout"), timeoutMs);
  const onAbort = () => kill("aborted");
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const [stdout, stderr] = await Promise.all([
      readCapped(proc.stdout, maxStdout, () => kill("overflow")),
      readCapped(proc.stderr, 16 * 1024 * 1024, () => {}),
    ]);
    const code = await proc.exited;
    if (signal.aborted) throw abortFailure(signal);
    if (failure !== null) throw new ToolError(failure);
    if (code !== 0) throw new ToolError(`exit ${code}`);
    return { code, stdout, stderr: new TextDecoder().decode(stderr) };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

/** Duration from the container, or null when ffprobe cannot read the file as media. */
export async function probeDurationMs(
  tools: MediaTools,
  path: string,
  signal: AbortSignal,
): Promise<number | null> {
  try {
    const { stdout } = await run(
      [tools.ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "json", path],
      { timeoutMs: 60_000, signal, maxStdout: 64 * 1024 },
    );
    const parsed: unknown = JSON.parse(new TextDecoder().decode(stdout));
    const seconds = Number((parsed as { format?: { duration?: unknown } }).format?.duration);
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null;
  } catch (error) {
    if (error instanceof JobFailure) throw error;
    return null;
  }
}

/**
 * The one audio file every recognizer and the player use: first audio stream, 16 kHz mono MP3 at
 * 64 kbps (a 3-hour video is about 86 MB). Written beside the target and renamed when complete.
 */
export async function normalizeAudio(
  tools: MediaTools,
  input: string,
  output: string,
  expectedMs: number,
  signal: AbortSignal,
): Promise<void> {
  const partial = `${output}.part`;
  try {
    await run(
      [
        tools.ffmpeg,
        ...["-nostdin", "-hide_banner", "-v", "error", "-y", "-i", input],
        ...["-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000"],
        ...["-c:a", "libmp3lame", "-b:a", "64k", "-f", "mp3", partial],
      ],
      { timeoutMs: 120_000 + expectedMs / 8, signal, maxStdout: 64 * 1024 },
    );
    await rename(partial, output);
  } catch (error) {
    await rm(partial, { force: true });
    if (error instanceof ToolError) {
      throw new JobFailure("source_unsupported", "没有找到可用的音轨，或音频无法解码");
    }
    throw error;
  }
}

/**
 * One pass, two thresholds. `silent`: at least 0.3 s below -35 dBFS, where ordinary speech
 * pauses sit. `quiet`: at least 0.2 s below -25 dBFS, the fallback cut points for speech over
 * background music. The named filter instances tag their log lines.
 */
const SILENCE_GRAPH =
  "[0:a:0]asplit=2[a][b];" +
  "[a]silencedetect@silent=noise=-35dB:d=0.3[x];" +
  "[b]silencedetect@quiet=noise=-25dB:d=0.2[y];" +
  "[x][y]amix=inputs=2";

export async function detectSilences(
  tools: MediaTools,
  path: string,
  durationMs: number,
  signal: AbortSignal,
): Promise<Silences> {
  const { stderr } = await run(
    [
      tools.ffmpeg,
      ...["-nostdin", "-hide_banner", "-nostats", "-v", "info", "-i", path],
      ...["-filter_complex", SILENCE_GRAPH, "-f", "null", "-"],
    ],
    { timeoutMs: 60_000 + durationMs / 20, signal, maxStdout: 64 * 1024 },
  ).catch(toolFailure("静音检测失败"));
  return {
    silent: parseSilences(stderr, "silent", durationMs),
    quiet: parseSilences(stderr, "quiet", durationMs),
  };
}

function seconds(ms: number): string {
  return (ms / 1000).toFixed(3);
}

/** A piece of the normalised MP3, copied without re-encoding (cuts land on 36 ms frames). */
export function extractMp3(tools: MediaTools, path: string, span: Span, signal: AbortSignal) {
  return run(
    [
      tools.ffmpeg,
      ...[
        "-nostdin",
        "-v",
        "error",
        "-ss",
        seconds(span.startMs),
        "-t",
        seconds(span.endMs - span.startMs),
      ],
      ...["-i", path, "-map", "0:a:0", "-c:a", "copy", "-f", "mp3", "pipe:1"],
    ],
    { timeoutMs: 60_000, signal, maxStdout: 32 * 1024 * 1024 },
  )
    .then((result) => result.stdout)
    .catch(toolFailure("音频切块失败"));
}

/** A piece of the normalised MP3 as 16 kHz mono 16-bit PCM. */
export function extractPcm(tools: MediaTools, path: string, span: Span, signal: AbortSignal) {
  return run(
    [
      tools.ffmpeg,
      ...[
        "-nostdin",
        "-v",
        "error",
        "-ss",
        seconds(span.startMs),
        "-t",
        seconds(span.endMs - span.startMs),
      ],
      ...["-i", path, "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"],
    ],
    { timeoutMs: 60_000, signal, maxStdout: 64 * 1024 * 1024 },
  )
    .then((result) => result.stdout)
    .catch(toolFailure("音频切块失败"));
}

function toolFailure(detail: string) {
  return (error: unknown): never => {
    if (error instanceof ToolError) throw new JobFailure("internal", detail);
    throw error;
  };
}
