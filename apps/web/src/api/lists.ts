// What a change to one video does to the lists and counts the page already holds, so the page
// shows it the moment the server has answered instead of after every list is fetched again.
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type {
  LibraryCategories,
  LibraryCategory,
  LibraryItem,
  LibrarySort,
  VideoSummary,
} from "@verbatim/contract";
import { compareOrder, hasFailed, inCategory, isProcessing, splitHashtags } from "@verbatim/core";
import { foldsSeries, isPart, itemOrderKey, seriesFromPart, videoItem, withPart } from "./items";
import { keys, type ListPage } from "./queries";

/**
 * The loaded pages of a list in `sort`, with a video new to it put where that order has it. When
 * its place is past what is loaded (more pages to come), only the total grows: it will be on a
 * later page. A video already listed is replaced where it stands. In a list that folds series
 * (`folds`), a part of a series already listed goes into that series' card instead, and a part of
 * one not listed yet comes in as a card of its own series.
 */
export function withVideo(
  pages: readonly ListPage[],
  video: VideoSummary,
  sort: LibrarySort,
  folds = true,
): ListPage[] {
  const listed = (item: LibraryItem) => item.kind === "video" && item.video.id === video.id;
  if (pages.some((page) => page.items.some(listed))) {
    return pages.map((page) => ({
      ...page,
      items: page.items.map((item) => (listed(item) ? videoItem(video) : item)),
    }));
  }
  const series = folds && isPart(video) ? video.series.id : null;
  const holds = (item: LibraryItem) => item.kind === "series" && item.series.id === series;
  if (series !== null && pages.some((page) => page.items.some(holds))) {
    return pages.map((page) => ({
      ...page,
      items: page.items.map((item) =>
        item.kind === "series" && holds(item)
          ? { kind: "series", series: withPart(item.series, video) }
          : item,
      ),
    }));
  }
  const added: LibraryItem =
    folds && isPart(video) ? { kind: "series", series: seriesFromPart(video) } : videoItem(video);
  const key = itemOrderKey(added, sort);
  const comesBefore = (item: LibraryItem) => compareOrder(key, itemOrderKey(item, sort), sort) < 0;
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
    items.splice(at < 0 ? items.length : at, 0, added);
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
  addVideos(client, [video]);
}

/** Several videos the server has just made (a series' parts), with one refresh behind them. */
export function addVideos(client: QueryClient, videos: readonly VideoSummary[]): void {
  if (videos.length === 0) return;
  const lists = client.getQueriesData<InfiniteData<ListPage>>({ queryKey: keys.videoLists });
  for (const [queryKey, data] of lists) {
    const { category, sort } = queryKey[2] as {
      category: LibraryCategory | null;
      sort: LibrarySort;
    };
    if (!data) continue;
    let pages = data.pages;
    for (const video of videos) {
      if (inCategory(video, category ?? undefined))
        pages = withVideo(pages, video, sort, foldsSeries(category));
    }
    if (pages !== data.pages)
      client.setQueryData<InfiniteData<ListPage>>(queryKey, { ...data, pages });
  }
  client.setQueryData<LibraryCategories>(
    keys.categories,
    (old) => old && videos.reduce(withAdded, old),
  );
  void client.invalidateQueries({ queryKey: keys.videos });
  void client.invalidateQueries({ queryKey: keys.allSeries });
}
