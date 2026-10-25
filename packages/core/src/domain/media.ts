import type { Platform } from "@verbatim/contract";
import { DomainError } from "../ports/library";

/** Accepted upload extensions and the MIME types each may declare (same table as the old service). */
const UPLOAD_TYPES: Record<string, readonly string[]> = {
  ".mp3": ["audio/mpeg", "audio/mp3"],
  ".wav": ["audio/wav", "audio/x-wav"],
  ".m4a": ["audio/mp4", "audio/x-m4a"],
  ".aac": ["audio/aac"],
  ".ogg": ["audio/ogg", "video/ogg", "application/ogg"],
  ".flac": ["audio/flac", "audio/x-flac"],
  ".mp4": ["video/mp4"],
  ".mov": ["video/quicktime"],
  ".webm": ["video/webm", "audio/webm"],
  ".mkv": ["video/x-matroska"],
  ".avi": ["video/x-msvideo"],
};

/** A file name safe to use on disk: no directories, only plain characters, never empty. */
export function safeFilename(name: string): string {
  const base = name.replaceAll("\\", "/").split("/").pop() ?? "";
  const clean = base
    .replace(/[^\p{L}\p{N}._\- ]/gu, "_")
    .replace(/^[ .]+|[ .]+$/g, "")
    .slice(0, 180);
  return clean || "media";
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/** Checks an upload's extension against its declared MIME type; returns the safe file name. */
export function validateUpload(filename: string, contentType: string): string {
  const clean = safeFilename(filename);
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  const allowed = UPLOAD_TYPES[extensionOf(clean)];
  if (!allowed) throw new DomainError("unsupported_source", "不支持这种文件格式");
  if (!allowed.includes(mime))
    throw new DomainError("unsupported_source", "文件扩展名和类型不匹配");
  return clean;
}

/** Title for an uploaded file: its name without the extension. */
export function titleFromFilename(filename: string): string {
  const ext = extensionOf(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  return (stem.trim() || filename).slice(0, 200);
}

const AUDIO_MIME: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".webm": "audio/webm",
  ".mp4": "audio/mp4",
};

/** MIME type for serving kept audio to the player. */
export function audioMime(path: string): string {
  return AUDIO_MIME[extensionOf(path)] ?? "application/octet-stream";
}

/**
 * Why a video cannot be transcribed again (`VideoDetail.transcribeAgain` is false): the server
 * has neither the original nor the kept audio, and only Bilibili, Douyin, 学丞 and public links can be
 * fetched again. The API refuses with these words; the website shows them in place of the button.
 * A 小鹅通 lesson is handed over again from its own page: the extension's panel offers that once
 * its transcription has failed, and the server takes the import over the old one (no deleting).
 */
export function noAudioReason(platform: Platform): string {
  if (platform === "youtube") return "YouTube 视频是用字幕导入的，没有音频可以重新转录";
  if (platform === "upload") return "音频已经不在服务器上了，请重新上传这个文件";
  return "音频已经不在服务器上了：请在电脑上打开这个视频的页面，点 Verbatim 扩展面板里的「重新交给 Verbatim」";
}
