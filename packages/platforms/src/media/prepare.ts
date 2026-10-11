import { copyFile, link, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { JobFailure } from "@verbatim/core";
import { type MediaTools, normalizeAudio, probeDurationMs, probeMedia } from "./tools";

/** File name of the normalised audio inside a job's work directory. */
export const AUDIO_FILE = "audio.mp3";

export function tooLong(maxDurationMs: number): JobFailure {
  const hours = Math.round((maxDurationMs / 3_600_000) * 10) / 10;
  return new JobFailure("media_too_long", `视频超过 ${hours} 小时的时长上限`);
}

/**
 * Puts `input` at `output` without reading it through: a hard link, or a copy where the two are
 * on different file systems. Either way `output` stays whole if `input` is moved or deleted.
 */
async function place(input: string, output: string): Promise<void> {
  if (resolve(input) === resolve(output)) return;
  await rm(output, { force: true });
  try {
    await link(input, output);
  } catch {
    await copyFile(input, output);
  }
}

/**
 * Checks a media file on disk and turns it into the job's normalised audio.
 * Returns the audio path and its measured duration.
 *
 * A file that already is normalised audio (what the server kept from an earlier attempt, or after
 * an earlier transcription) is used as it is: encoding it again would cost seconds of CPU and
 * another generation of MP3 loss, for the same thing.
 */
export async function prepareAudio(
  tools: MediaTools,
  input: string,
  workDir: string,
  maxDurationMs: number,
  signal: AbortSignal,
): Promise<{ audioPath: string; durationMs: number }> {
  const source = await probeMedia(tools, input, signal);
  if (source === null) {
    throw new JobFailure("source_unsupported", "无法识别的音视频文件，可能已损坏或格式不受支持");
  }
  if (source.durationMs > maxDurationMs) throw tooLong(maxDurationMs);
  const audioPath = join(workDir, AUDIO_FILE);
  if (source.normalized) {
    await place(input, audioPath);
    return { audioPath, durationMs: source.durationMs };
  }
  await normalizeAudio(tools, input, audioPath, source.durationMs, signal);
  const durationMs = await probeDurationMs(tools, audioPath, signal);
  if (durationMs === null) throw new JobFailure("internal", "音频转换后无法读取");
  return { audioPath, durationMs };
}
