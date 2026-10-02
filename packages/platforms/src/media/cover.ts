import { join } from "node:path";
import { throwIfAborted } from "../failures";
import { grabFrame, type MediaTools } from "./tools";

/** File name of a cover inside a job's work directory (or `fetchCover`'s destination). */
export const COVER_FILE = "cover.jpg";

/**
 * A cover from the media itself, as `<workDir>/cover.jpg`: the frame at a fifth of the way in
 * (at most a minute, past black intros and title cards), else the first picture, which is how an
 * audio file's embedded artwork is found. Null without a video stream. Never fails the job: only
 * an abort is rethrown.
 */
export async function coverFromMedia(
  tools: MediaTools,
  input: string,
  workDir: string,
  durationMs: number,
  signal: AbortSignal,
): Promise<string | null> {
  const output = join(workDir, COVER_FILE);
  const atMs = Math.min(Math.floor(durationMs / 5), 60_000);
  try {
    if (atMs > 0 && (await grabFrame(tools, input, output, { atMs }, signal))) return output;
    return (await grabFrame(tools, input, output, {}, signal)) ? output : null;
  } catch {
    throwIfAborted(signal);
    return null;
  }
}
