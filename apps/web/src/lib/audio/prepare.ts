// What actually goes up for a local file: big MP4/MOV videos (screen recordings, videos saved from
// Douyin) become their sound only, videos without sound are stopped before uploading, everything
// else goes up as it is. The media library is imported only when a video is picked, so the library
// page does not grow.

/**
 * Videos larger than this are uploaded as their sound alone. An iPhone screen recording runs about
 * 50 MB a minute while its sound is under 1 MB, which is the difference between minutes and hours
 * on mobile data. Smaller videos go up whole, so the server still takes the cover from a frame.
 */
export const EXTRACT_ABOVE_BYTES = 50 * 1024 * 1024;

const MP4_TYPES = new Set(["video/mp4", "video/quicktime", "video/x-m4v"]);
const MP4_EXTENSIONS = new Set(["mp4", "m4v", "mov"]);

/** MP4 and MOV videos: what phones record and save, and all this browser-side cut understands. */
export function isMp4Video(file: { name: string; type: string }): boolean {
  if (file.type) return MP4_TYPES.has(file.type.toLowerCase());
  return MP4_EXTENSIONS.has(file.name.split(".").pop()?.toLowerCase() ?? "");
}

/** `课程录屏.MOV` → `课程录屏.m4a`: the name the sound of a video goes up as (./extract.ts). */
export function audioFileName(name: string): string {
  const base = name.replace(/\.[^.]*$/, "").trim();
  return `${base || "audio"}.m4a`;
}

/**
 * The name and type `file` goes up as: a big MP4/MOV video as its sound, an .m4a (`prepareUpload`
 * cuts it out first); anything else as it is. What the server is asked to take.
 */
export function sentAs(
  file: { name: string; type: string; size: number },
  extractAbove = EXTRACT_ABOVE_BYTES,
): { name: string; type: string } {
  if (!isMp4Video(file) || file.size <= extractAbove) return file;
  return { name: audioFileName(file.name), type: "audio/mp4" };
}

/**
 * For `<input type="file">`: `video/*` makes phones offer the photo library next to files. Only
 * what the picker offers: what is picked is then checked like a dropped file (`isUploadable`).
 */
export const UPLOAD_ACCEPT = "video/*,audio/*,.mkv";

export const SILENT_VIDEO =
  "这个视频没有声音，转录不了。录屏时要把声音一起录下来：iPhone 录屏会录下 App 里的声音，录之前确认没有静音；安卓录屏时，声音来源选「媒体声音」或「系统声音」。";

export type Prepared =
  /** Upload `file` (the original or its sound); `from` is the original size when it was cut. */
  | { kind: "upload"; file: File; from: number | null }
  /** A video without sound: nothing to upload. */
  | { kind: "silent" };

export async function prepareUpload(
  file: File,
  {
    signal,
    onExtracting,
    extractAbove = EXTRACT_ABOVE_BYTES,
  }: {
    signal: AbortSignal;
    /** Called with 0–100 while the sound is being cut out. */
    onExtracting: (percent: number) => void;
    extractAbove?: number;
  },
): Promise<Prepared> {
  const original: Prepared = { kind: "upload", file, from: null };
  if (!isMp4Video(file)) return original;
  const extract = file.size > extractAbove;
  if (extract) onExtracting(0);
  try {
    const [{ readSound }, { coverTime, videoFrame }] = await Promise.all([
      import("./extract"),
      import("./cover"),
    ]);
    const sound = await readSound(file, {
      extract,
      signal,
      onProgress: onExtracting,
      cover: (duration) => videoFrame(file, coverTime(duration), signal),
    });
    if (sound.kind === "silent") return { kind: "silent" };
    if (sound.kind === "audio" && sound.file.size < file.size) {
      return { kind: "upload", file: sound.file, from: file.size };
    }
    return original;
  } catch (error) {
    if (signal.aborted) throw error;
    // Anything this browser cannot do (another codec, a damaged file, an old phone, the chunk
    // failing to load) is no reason to stop: the server copes with the file itself.
    return original;
  }
}
