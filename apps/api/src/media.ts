import { join } from "node:path";
import { DomainError } from "@verbatim/core";
import { coverFile, type DataPaths, type Db, findVideo, keptMediaFile } from "@verbatim/db";

/** Parses a single `bytes=a-b` range; null for no header, "invalid" when it cannot be served. */
export function parseRange(header: string | null, size: number) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return "invalid" as const;
  let start: number;
  let end: number;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (suffix === 0) return "invalid" as const;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start > end || start >= size) return "invalid" as const;
  return { start, end };
}

/** Kept audio for the player, with Range support so seeking works. */
export async function serveMedia(
  db: Db,
  paths: DataPaths,
  userId: string,
  id: string,
  rangeHeader: string | null,
  retentionMs: number | null,
  now = Date.now(),
): Promise<Response> {
  const video = findVideo(db, userId, id);
  if (!video) throw new DomainError("not_found", "视频不存在");
  const media = keptMediaFile(db, video.id, retentionMs, now);
  const file = media ? Bun.file(join(paths.media, media.path)) : null;
  if (!media || !file || !(await file.exists())) {
    throw new DomainError("not_found", "音频已过期或不存在");
  }
  const size = file.size;
  const headers = {
    "Accept-Ranges": "bytes",
    "Content-Type": media.mime,
    "Cache-Control": "private, max-age=3600",
  };
  const range = parseRange(rangeHeader, size);
  if (range === "invalid") {
    return new Response(null, {
      status: 416,
      headers: { ...headers, "Content-Range": `bytes */${size}` },
    });
  }
  if (range === null) {
    return new Response(file, { headers: { ...headers, "Content-Length": String(size) } });
  }
  return new Response(file.slice(range.start, range.end + 1), {
    status: 206,
    headers: {
      ...headers,
      "Content-Length": String(range.end - range.start + 1),
      "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
    },
  });
}

/**
 * A video's cover. Its URL carries when it was saved, so a new cover is a new URL and this one
 * can be cached for good — privately, since it belongs to one person's library.
 */
export async function serveCover(
  db: Db,
  paths: DataPaths,
  userId: string,
  id: string,
): Promise<Response> {
  const video = findVideo(db, userId, id);
  if (!video) throw new DomainError("not_found", "视频不存在");
  const file = Bun.file(coverFile(paths, video.id));
  if (!(await file.exists())) {
    throw new DomainError("not_found", "这个视频还没有封面");
  }
  return new Response(file, {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(file.size),
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
