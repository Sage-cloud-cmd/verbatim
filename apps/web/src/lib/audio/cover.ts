// A frame of a local video as a small JPEG, taken with a <video> element, to embed as the cover of
// the sound cut from it: the server takes covers from the video, which it no longer gets. Best
// effort: null when this browser cannot decode the video (HEVC on many Android phones), draws
// nothing but black, or takes too long.

const MAX_WIDTH = 640;
const TIMEOUT_MS = 5000;

/** Where the server takes a cover from a video: a fifth of the way in, at most a minute. */
export function coverTime(durationSeconds: number): number {
  return Math.max(0.1, Math.min(durationSeconds / 5, 60));
}

function once(target: HTMLVideoElement, event: "loadeddata" | "seeked"): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      target.removeEventListener(event, done);
      target.removeEventListener("error", fail);
      resolve();
    };
    const fail = () => {
      target.removeEventListener(event, done);
      target.removeEventListener("error", fail);
      reject(new Error("video cannot be decoded"));
    };
    target.addEventListener(event, done);
    target.addEventListener("error", fail);
  });
}

/** True when every sampled pixel is (nearly) black or transparent: the frame was not drawn. */
function blank(context: CanvasRenderingContext2D, width: number, height: number): boolean {
  const { data } = context.getImageData(0, 0, width, height);
  const step = Math.max(4, Math.floor(data.length / 4 / 2000)) * 4;
  for (let i = 0; i < data.length; i += step) {
    const lit = Math.max(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0);
    if (lit > 12 && (data[i + 3] ?? 0) > 0) return false;
  }
  return true;
}

export async function videoFrame(
  file: Blob,
  atSeconds: number,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const seek = (async () => {
      const loaded = once(video, "loadeddata");
      video.src = url;
      await loaded;
      const seeked = once(video, "seeked");
      video.currentTime = Math.min(atSeconds, Math.max(0, (video.duration || 0) - 0.1));
      await seeked;
    })();
    seek.catch(() => {}); // when `late` wins, a later failure here is of no interest
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), TIMEOUT_MS);
      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
    await Promise.race([seek, late]);
    if (!video.videoWidth || !video.videoHeight) return null;
    const width = Math.min(MAX_WIDTH, video.videoWidth);
    const height = Math.round((video.videoHeight * width) / video.videoWidth);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(video, 0, 0, width, height);
    if (blank(context, width, height)) return null;
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.82),
    );
    return jpeg ? new Uint8Array(await jpeg.arrayBuffer()) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
