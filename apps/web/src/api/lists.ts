// What a change to one video does to the lists and counts the page already holds, so the page
// shows it the moment the server has answered instead of after every list is fetched again.
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type {
  LibraryCategories,
  LibraryCategory,
  LibrarySort,
  VideoSummary,
} from "@verbatim/contract";
import {
  compareOrder,
  hasFailed,
  inCategory,
  isProcessing,
  orderKey,
  splitHashtags,
} from "@verbatim/core";
import { keys, type ListPage } from "./queries";

/** Only what a list holds of a video (a full record carries more). */
export function summaryOf(video: VideoSummary): VideoSummary {
  return {
    id: video.id,
    title: video.title,
    platform: video.platform,
    sourceUrl: video.sourceUrl,
    durationMs: video.durationMs,
    createdAt: video.createdAt,
    ...(video.transcribedAt === undefined ? {} : { transcribedAt: video.transcribedAt }),
    ...(video.transcriptRevision === undefined
      ? {}
      : { transcriptRevision: video.transcriptRevision }),
    transcript: video.transcript,
    notes: video.notes,
    coverUrl: video.coverUrl,
  };
}

/**
 * The loaded pages of a list in `sort`, with a video new to it put where that order has it. When
 * its place is past what is loaded (more pages to come), only the total grows: it will be on a
 * later page. A video already listed is replaced where it stands.
 */
export function withVideo(
  pages: readonly ListPage[],
  video: VideoSummary,
  sort: LibrarySort,
): ListPage[] {
  if (pages.some((page) => page.items.some((v) => v.id === video.id))) {
    return pages.map((page) => ({
      ...page,
      items: page.items.map((v) => (v.id === video.id ? video : v)),
    }));
  }
  const key = orderKey(video, sort);
  const comesBefore = (v: VideoSummary) => compareOrder(key, orderKey(v, sort), sort) < 0;
  let placed = false;
  const next = pages.map((page, index) => {
    const grown = { ...page, total: page.total + 1 };
    if (placed) return grown;
    const at = page.items.findIndex(comesBefore);
    const last = index === pages.length - 1;
    // After everything loaded: certain only when nothing more is to come.
    if (at < 0 && !(last && page.nextCursor === null)) return grown;
    placed = true;
    const items = [...page.items];
    items.splice(at < 0 ? items.length : at, 0, video);
    return { ...grown, items };
  });
  return next;
}

/** The category counts with one more video in them (the reverse of taking a deleted one out). */
export function withAdded(counts: LibraryCategories, video: VideoSummary): LibraryCategories {
  const own = new Set(splitHashtags(video.title).tags);
  const tags = counts.tags.map((t) => (own.delete(t.tag) ? { ...t, count: t.count + 1 } : t));
  // A hashtag seen for the first time goes last; the next refresh puts the bar in order.
  for (const tag of own) tags.push({ tag, count: 1 });
  return {
    total: counts.total + 1,
    active: counts.active + (isProcessing(video) ? 1 : 0),
    failed: counts.failed + (hasFailed(video) ? 1 : 0),
    untagged: counts.untagged + (splitHashtags(video.title).tags.length === 0 ? 1 : 0),
    tags,
  };
}

/**
 * A video the server has just made: into every held list it belongs in, and into the counts, at
 * once. The lists are then refreshed behind the page's back, without anything waiting for it.
 */
export function addVideo(client: QueryClient, video: VideoSummary): void {
  const lists = client.getQueriesData<InfiniteData<ListPage>>({ queryKey: keys.videoLists });
  for (const [queryKey, data] of lists) {
    const { category, sort } = queryKey[2] as {
      category: LibraryCategory | null;
      sort: LibrarySort;
    };
    if (!data || !inCategory(video, category ?? undefined)) continue;
    client.setQueryData<InfiniteData<ListPage>>(queryKey, {
      ...data,
      pages: withVideo(data.pages, video, sort),
    });
  }
  client.setQueryData<LibraryCategories>(keys.categories, (old) => old && withAdded(old, video));
  void client.invalidateQueries({ queryKey: keys.videos });
}
