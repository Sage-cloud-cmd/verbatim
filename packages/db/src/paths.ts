import { mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Where files live under the data directory. The API writes uploads and imported originals;
 * the worker turns originals into kept audio and cleans up. Both processes use this one layout.
 */
export type DataPaths = {
  root: string;
  /** Uploads in flight: `<uploadId>.part`, removed after 24 hours if never used. */
  uploads: string;
  /** Original media for file-based videos until they are transcribed: `<videoId>/<name>`. */
  sources: string;
  /** Audio kept for the player: `<videoId>/<name>`, expires after the retention period. */
  media: string;
  /** Each video's cover, `<videoId>.jpg`, kept as long as the video. */
  covers: string;
  /** Scratch space for one job: `<jobId>/`. */
  work: string;
  /** Scratch space for downloads during an extension import. */
  incoming: string;
};

export function dataPaths(root: string): DataPaths {
  const paths = {
    root,
    uploads: join(root, "uploads"),
    sources: join(root, "sources"),
    media: join(root, "media"),
    covers: join(root, "covers"),
    work: join(root, "work"),
    incoming: join(root, "incoming"),
  };
  for (const dir of Object.values(paths)) mkdirSync(dir, { recursive: true });
  return paths;
}

/** Where a video's cover is kept: `covers/<videoId>.jpg`. */
export function coverFile(paths: DataPaths, videoId: string): string {
  return join(paths.covers, `${videoId}.jpg`);
}
