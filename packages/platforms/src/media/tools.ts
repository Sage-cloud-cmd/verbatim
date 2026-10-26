import { rename, rm, stat } from "node:fs/promises";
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

/** The tool stopped reading its standard input (it exited, or was killed). */
class InputClosed extends Error {}

/** Hands one piece to the tool's standard input once it has taken the one before. */
export type Feed = (write: (chunk: Uint8Array) => Promise<void>) => Promise<void>;

/**
 * `run`, with `feed` writing the tool's standard input. Each write waits until the pipe has taken
 * the piece (its backpressure), so what is held here is the piece being written. Should `feed`
 * fail, the tool is killed and `feed`'s error is what this throws; should the tool exit while
 * `feed` is still writing, its exit is what counts (a clean exit before the end of the input
 * counts as a failure too).
 */
async function runFed(
  cmd: string[],
  feed: Feed,
  { timeoutMs, signal }: { timeoutMs: number; signal: AbortSignal },
): Promise<void> {
  throwIfAborted(signal);
  let proc: ReturnType<typeof Bun.spawn<"pipe", "pipe", "pipe">>;
  try {
    proc = Bun.spawn(cmd, { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  } catch {
    throw new JobFailure("internal", `服务器缺少 ${cmd[0]?.split("/").at(-1) ?? "媒体工具"}`);
  }
  let failure: string | null = null;
  let exited = false;
  const kill = (why: string) => {
    failure ??= why;
    proc.kill("SIGKILL");
  };
  const exit = proc.exited.then((code) => {
    exited = true;
    return code;
  });
  const timer = setTimeout(() => kill("timeout"), timeoutMs);
  const onAbort = () => kill("aborted");
  signal.addEventListener("abort", onAbort, { once: true });
  const outputs = Promise.all([
    readCapped(proc.stdout, 64 * 1024, () => {}),
    readCapped(proc.stderr, 1024 * 1024, () => {}),
  ]);
  const write = async (chunk: Uint8Array) => {
    if (exited || failure !== null) throw new InputClosed();
    await proc.stdin.write(chunk);
    await proc.stdin.flush();
    if (exited) throw new InputClosed();
  };
  try {
    let cutShort = false;
    try {
      await feed(write);
      await proc.stdin.end();
    } catch (error) {
      if (!(error instanceof InputClosed)) {
        kill("feed");
        await Promise.all([exit, outputs]);
        throw error;
      }
      cutShort = true;
    }
    await outputs;
    const code = await exit;
    if (signal.aborted) throw abortFailure(signal);
    if (failure !== null) throw new ToolError(failure);
    if (code !== 0) throw new ToolError(`exit ${code}`);
    if (cutShort) throw new ToolError("stopped reading");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

/** What `normalizeAudio` writes: 16 kHz mono MP3 at a constant 64 kbps. */
const NORMALIZED_MP3 = [
  "-ac",
  "1",
  "-ar",
  "16000",
  "-c:a",
  "libmp3lame",
  "-b:a",
  "64k",
  "-f",
  "mp3",
];

/**
 * The sound of an MPEG-TS stream fed through standard input (one stretch of a replay, its
 * segments in order) encoded as `normalizeAudio` writes it, at `output`. ffmpeg reads nothing but
 * its standard input: the only input protocol allowed is `pipe`. Written beside the target and
 * renamed when complete. A stream with no sound, or one ffmpeg cannot read, is
 * `source_unsupported`; `feed`'s own failure passes through as it is.
 */
export async function encodeStreamAudio(
  tools: MediaTools,
  feed: Feed,
  output: string,
  { timeoutMs, signal }: { timeoutMs: number; signal: AbortSignal },
): Promise<void> {
  const partial = `${output}.part`;
  try {
    await runFed(
      [
        tools.ffmpeg,
        ...["-nostdin", "-hide_banner", "-v", "error", "-y"],
        ...["-protocol_whitelist", "pipe", "-f", "mpegts", "-i", "pipe:0"],
        ...["-map", "0:a:0", "-vn", "-sn", "-dn", ...NORMALIZED_MP3, partial],
      ],
      feed,
      { timeoutMs, signal },
    );
    await rename(partial, output);
  } catch (error) {
    await rm(partial, { force: true });
    if (error instanceof ToolError) {
      throw new JobFailure("source_unsupported", "回放里没有可用的音轨，或音频无法解码");
    }
    throw error;
  }
}

/**
 * MP3 files of the same parameters (what `encodeStreamAudio` writes) joined one after another
 * into `output`, without re-encoding: ffmpeg's concat demuxer over a list it may only read local
 * files from. Written beside the target and renamed when complete.
 */
export async function concatMp3(
  tools: MediaTools,
  inputs: readonly string[],
  output: string,
  signal: AbortSignal,
): Promise<void> {
  const partial = `${output}.part`;
  const list = `${output}.list`;
  try {
    const quoted = inputs.map((path) => `file '${path.replaceAll("'", "'\\''")}'`);
    await Bun.write(list, `ffconcat version 1.0\n${quoted.join("\n")}\n`);
    await run(
      [
        tools.ffmpeg,
        ...["-nostdin", "-hide_banner", "-v", "error", "-y"],
        ...["-protocol_whitelist", "file", "-f", "concat", "-safe", "0", "-i", list],
        ...["-map", "0:a:0", "-c:a", "copy", "-f", "mp3", partial],
      ],
      { timeoutMs: 600_000, signal, maxStdout: 64 * 1024 },
    );
    await rename(partial, output);
  } catch (error) {
    await rm(partial, { force: true });
    if (error instanceof ToolError) throw new JobFailure("internal", "回放音频拼接失败");
    throw error;
  } finally {
    await rm(list, { force: true });
  }
}

/**
 * What ffprobe makes of a file: its duration from the container and whether it already is what
 * `normalizeAudio` writes, going by its contents, never its name: an MP3 file holding nothing but
 * one 16 kHz mono stream at a constant 64 kbps. (A variable-bitrate file averages some other
 * figure, and its chunks could not be cut without re-encoding: seeking in one is approximate.)
 */
export type MediaProbe = { durationMs: number; normalized: boolean };

const PROBE_ENTRIES =
  "format=format_name,duration:stream=codec_type,codec_name,sample_rate,channels,bit_rate";

/** Null when ffprobe cannot read the file as media. */
export async function probeMedia(
  tools: MediaTools,
  path: string,
  signal: AbortSignal,
): Promise<MediaProbe | null> {
  try {
    const { stdout } = await run(
      [tools.ffprobe, "-v", "error", "-show_entries", PROBE_ENTRIES, "-of", "json", path],
      { timeoutMs: 60_000, signal, maxStdout: 256 * 1024 },
    );
    const parsed = JSON.parse(new TextDecoder().decode(stdout)) as {
      format?: { format_name?: unknown; duration?: unknown };
      streams?: Record<string, unknown>[];
    };
    const seconds = Number(parsed.format?.duration);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const only = streams.length === 1 ? streams[0] : undefined;
    const normalized =
      parsed.format?.format_name === "mp3" &&
      only?.codec_type === "audio" &&
      only.codec_name === "mp3" &&
      Number(only.sample_rate) === 16_000 &&
      only.channels === 1 &&
      Number(only.bit_rate) === 64_000;
    return { durationMs: Math.round(seconds * 1000), normalized };
  } catch (error) {
    if (error instanceof JobFailure) throw error;
    return null;
  }
}

/** Duration from the container, or null when ffprobe cannot read the file as media. */
export async function probeDurationMs(
  tools: MediaTools,
  path: string,
  signal: AbortSignal,
): Promise<number | null> {
  return (await probeMedia(tools, path, signal))?.durationMs ?? null;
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
        ...["-map", "0:a:0", "-vn", "-sn", "-dn", ...NORMALIZED_MP3, partial],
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

/** Image demuxers a downloaded cover may be opened with: never a playlist or a container. */
const IMAGE_FORMATS = "jpeg_pipe,png_pipe,webp_pipe,gif,gif_pipe,bmp_pipe";

/** Larger pictures (8K is 33 MP) are refused before decoding: a small file can claim gigabytes. */
const MAX_PIXELS = "50000000";

/**
 * One picture from the first video stream as a JPEG at most 640 wide, keeping the aspect ratio.
 * `atMs` seeks before opening the input: fast, but a still picture (an MP3's artwork) then yields
 * nothing; without it the first frame is taken. `imageOnly` opens the input only as an image file.
 * Written beside `output` and renamed when complete. False when there was no picture to take or
 * ffmpeg could not decode one.
 */
export async function grabFrame(
  tools: MediaTools,
  input: string,
  output: string,
  { atMs = null, imageOnly = false }: { atMs?: number | null; imageOnly?: boolean },
  signal: AbortSignal,
): Promise<boolean> {
  const partial = `${output}.part`;
  try {
    await run(
      [
        tools.ffmpeg,
        ...["-nostdin", "-hide_banner", "-v", "error", "-y", "-max_pixels", MAX_PIXELS],
        ...(imageOnly ? ["-protocol_whitelist", "file", "-format_whitelist", IMAGE_FORMATS] : []),
        ...(atMs === null ? [] : ["-ss", seconds(atMs)]),
        ...["-i", input, "-map", "0:v:0", "-frames:v", "1", "-vf", "scale='min(640,iw)':-2"],
        ...["-q:v", "4", "-c:v", "mjpeg", "-f", "mjpeg", partial],
      ],
      { timeoutMs: 20_000, signal, maxStdout: 64 * 1024 },
    );
    // A seek past the only picture exits cleanly having written nothing.
    const bytes = await stat(partial).then(
      (s) => s.size,
      () => 0,
    );
    if (bytes === 0) return false;
    await rename(partial, output);
    return true;
  } catch (error) {
    if (error instanceof ToolError) return false;
    throw error;
  } finally {
    await rm(partial, { force: true });
  }
}

/**
 * One pass, four thresholds. `dead`: at least 0.5 s below -50 dBFS, where there is no sound to
 * speak of; only this is ever left out of what is recognised. The other three are cut points
 * and nothing more. `silent`: at least 0.3 s below -35 dBFS, where ordinary speech pauses sit
 * (and where quiet speech sits too: a recording peaking at -37 dBFS is "silent" throughout, which
 * is why it is not skipped). `quiet`: at least 0.2 s below -25 dBFS, and `soft`: at least 0.15 s
 * below -20 dBFS, the fallback cut points for speech over background music (in a 35-minute talk
 * over music: 7 pauses, 215 quiet moments, 1 195 soft ones; without the last, one cut in six of
 * its 2-minute chunks landed mid-word). The named filter instances tag their log lines.
 */
const SILENCE_GRAPH =
  "[0:a:0]asplit=4[a][b][c][d];" +
  "[a]silencedetect@dead=noise=-50dB:d=0.5[w];" +
  "[b]silencedetect@silent=noise=-35dB:d=0.3[x];" +
  "[c]silencedetect@quiet=noise=-25dB:d=0.2[y];" +
  "[d]silencedetect@soft=noise=-20dB:d=0.15[z];" +
  "[w][x][y][z]amix=inputs=4";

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
    dead: parseSilences(stderr, "dead", durationMs),
    silent: parseSilences(stderr, "silent", durationMs),
    quiet: parseSilences(stderr, "quiet", durationMs),
    soft: parseSilences(stderr, "soft", durationMs),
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
