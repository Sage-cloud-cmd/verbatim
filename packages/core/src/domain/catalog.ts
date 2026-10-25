import type {
  LibraryCategories,
  LibraryCategory,
  LibrarySort,
  VideoSummary,
} from "@verbatim/contract";
import { splitHashtags } from "./titles";

type Listed = Pick<
  VideoSummary,
  "id" | "title" | "durationMs" | "createdAt" | "transcribedAt" | "transcript" | "notes"
>;

/** Transcript or notes queued or running: the 处理中 category. */
export function isProcessing(video: Pick<VideoSummary, "transcript" | "notes">): boolean {
  const t = video.transcript.state;
  const n = video.notes.state;
  return (
    t === "queued" ||
    t === "fetching" ||
    t === "transcribing" ||
    n === "queued" ||
    n === "generating"
  );
}

/**
 * Transcript or notes failed: the 失败 category. A transcript there to read is not failed, even
 * when the latest attempt to transcribe it again did not finish (`ready` with `retryFailed`).
 */
export function hasFailed(video: Pick<VideoSummary, "transcript" | "notes">): boolean {
  return video.transcript.state === "failed" || video.notes.state === "failed";
}

/** Whether a video belongs to a category; with none, every video does. */
export function inCategory(video: Listed, category: LibraryCategory | undefined): boolean {
  if (category === undefined) return true;
  if (category === "active") return isProcessing(video);
  if (category === "failed") return hasFailed(video);
  const { tags } = splitHashtags(video.title);
  return category === "untagged" ? tags.length === 0 : tags.includes(category);
}

/** How many videos each category holds; hashtags most videos first, then in title order. */
export function countCategories(videos: readonly Listed[]): LibraryCategories {
  const tags = new Map<string, number>();
  let active = 0;
  let failed = 0;
  let untagged = 0;
  for (const video of videos) {
    if (isProcessing(video)) active++;
    if (hasFailed(video)) failed++;
    const own = new Set(splitHashtags(video.title).tags);
    if (own.size === 0) untagged++;
    for (const tag of own) tags.set(tag, (tags.get(tag) ?? 0) + 1);
  }
  return {
    total: videos.length,
    active,
    failed,
    untagged,
    tags: [...tags]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN")),
  };
}

/** Where a video sits in an order: compared field by field, the id last so no two tie. */
export type OrderKey = { primary: number; created: number; id: string };

/** A video's place in `sort`: added time, or length (unknown lengths sort as shortest). */
export function orderKey(video: Listed, sort: LibrarySort): OrderKey {
  const created = Date.parse(video.createdAt);
  return {
    primary:
      sort === "longest"
        ? (video.durationMs ?? -1)
        : sort === "recent_transcript"
          ? video.transcribedAt
            ? Date.parse(video.transcribedAt)
            : -1
          : created,
    created,
    id: video.id,
  };
}

/**
 * Negative when `a` comes first in `sort`: newest first, oldest first, or longest first (then
 * newest first). Ties fall back to the id, in the same direction as the added time.
 */
export function compareOrder(a: OrderKey, b: OrderKey, sort: LibrarySort): number {
  const up = sort === "oldest" ? 1 : -1;
  const byId = a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return (
    (sort === "longest" || sort === "recent_transcript" ? b.primary - a.primary : 0) ||
    up * (a.created - b.created) ||
    up * byId
  );
}
