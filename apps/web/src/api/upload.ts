// Step 2 of a local upload: PUT the raw bytes to the `putPath` the server handed out.
// XHR rather than fetch because fetch cannot report upload progress.
// `headers`: only the upload-link page passes one (its code, see ./uploadLink.ts).
import { validateUpload } from "@verbatim/core";
import { sentAs } from "../lib/audio/prepare";
import { ApiError, type ErrorCode, errorFromBody } from "./client";

/**
 * Failures worth trying again with the same file, without picking (or cutting) it anew: the
 * network, or the server busy or briefly broken. The upload-link page keeps the same list of its
 * own (features/uploadLink/useLinkUpload.ts).
 */
export const RETRYABLE_UPLOAD: ReadonlySet<ErrorCode> = new Set([
  "network",
  "internal",
  "invalid_response",
  "limit_reached",
]);

export function putFile(
  putPath: string,
  file: File,
  onProgress: (loaded: number, total: number) => void,
  signal: AbortSignal,
  headers: Record<string, string> = {},
): Promise<void> {
  // Only ever send the file back to our own origin.
  if (!putPath.startsWith("/") || putPath.startsWith("//")) {
    return Promise.reject(new ApiError("invalid_response", "上传地址不对", null));
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", putPath);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(errorFromBody(xhr.status, xhr.responseText, xhr.statusText));
    };
    xhr.onerror = () => reject(new ApiError("network", "网络连接失败", null));
    xhr.onabort = () => reject(new DOMException("上传已取消", "AbortError"));
    signal.addEventListener("abort", () => xhr.abort(), { once: true });
    if (signal.aborted) {
      xhr.abort();
      return;
    }
    xhr.send(file);
  });
}

const typesByExtension: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
};

/** Browsers leave `file.type` empty for some formats (mkv, opus); fall back to the extension. */
export function contentTypeOf(file: Pick<File, "name" | "type">): string {
  if (file.type) return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return typesByExtension[ext] ?? "application/octet-stream";
}

/**
 * Whether the server takes this file to transcribe, by the name and type it will go up as (a big
 * MP4/MOV video as its sound: `sentAs`): the server's own check (core `validateUpload`), so a
 * file dropped on the page and one picked with 上传 are told the same, before anything is sent.
 */
export function isUploadable(file: Pick<File, "name" | "type" | "size">): boolean {
  const sent = sentAs(file);
  try {
    validateUpload(sent.name, contentTypeOf(sent));
    return true;
  } catch {
    return false;
  }
}

/** What is said of a file the server would not take. */
export const NOT_UPLOADABLE =
  "这种格式传不了，只支持常见的音频和视频格式（mp3、m4a、wav、mp4、mov 等）";
