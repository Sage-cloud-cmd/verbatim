import { join } from "node:path";
import { JobFailure } from "@verbatim/core";
import { type MediaTools, normalizeAudio, probeDurationMs } from "./tools";

/** File name of the normalised audio inside a job's work directory. */
export const AUDIO_FILE = "audio.mp3";

export function tooLong(maxDurationMs: number): JobFailure {
  const hours = Math.round((maxDurationMs / 3_600_000) * 10) / 10;
  return new JobFailure("media_too_long", `视频超过 ${hours} 小时的时长上限`);
}

/**
 * Checks a media file on disk and turns it into the job's normalised audio.
 * Returns the audio path and its measured duration.
 */
export async function prepareAudio(
  tools: MediaTools,
  input: string,
  workDir: string,
  maxDurationMs: number,
  signal: AbortSignal,
): Promise<{ audioPath: string; durationMs: number }> {
  const sourceMs = await probeDurationMs(tools, input, signal);
  if (sourceMs === null) {
    throw new JobFailure("source_unsupported", "无法识别的音视频文件，可能已损坏或格式不受支持");
  }
  if (sourceMs > maxDurationMs) throw tooLong(maxDurationMs);
  const audioPath = join(workDir, AUDIO_FILE);
  await normalizeAudio(tools, input, audioPath, sourceMs, signal);
  const durationMs = await probeDurationMs(tools, audioPath, signal);
  if (durationMs === null) throw new JobFailure("internal", "音频转换后无法读取");
  return { audioPath, durationMs };
}
