// How the library is cut up on the page: the category chips, the hashtags under a title, and the
// counts with deleted-but-undoable videos taken out. Pure, so it can be tested.
import {
  type LibraryCategories,
  LibraryCategory,
  type LibrarySort,
  type VideoSummary,
} from "@verbatim/contract";
import { hasFailed, isProcessing, splitHashtags } from "@verbatim/core";
import type { IconName } from "../../components/icons.gen";

// ---------------------------------------------------------------- the URL

/**
 * The library's place in the URL. Absent means 全部, 最近添加 and no search, so the plain URL stays
 * clean. `q` is what is being searched for: opening a result and coming back finds it still there.
 */
export type LibrarySearch = {
  category?: LibraryCategory;
  sort?: Exclude<LibrarySort, "newest">;
  q?: string;
};

/** As long as the search route takes (`SearchQuery.q`). */
const MAX_TERM = 200;

export function parseLibrarySearch(raw: Record<string, unknown>): LibrarySearch {
  const search: LibrarySearch = {};
  const category = LibraryCategory.safeParse(raw.category);
  if (category.success) search.category = category.data;
  if (raw.sort === "oldest" || raw.sort === "longest") search.sort = raw.sort;
  // A term typed into the address by hand may arrive as a number ("2026").
  const q = typeof raw.q === "string" || typeof raw.q === "number" ? String(raw.q).trim() : "";
  if (q !== "") search.q = q.slice(0, MAX_TERM);
  return search;
}

export const sortLabel: Record<LibrarySort, string> = {
  newest: "最近添加",
  oldest: "最早添加",
  longest: "时长最长",
  recent_transcript: "最近转录完成",
};

// ---------------------------------------------------------------- category chips

export type Chip = {
  /** What the chip lists; undefined is the whole library. */
  category: LibraryCategory | undefined;
  label: string;
  count: number;
  icon?: IconName;
};

/**
 * The chips in order: 全部; 处理中 and 失败 when they hold any; each hashtag, most videos first;
 * 未分类 when the library has both tagged and untagged videos. The selected category always keeps
 * its chip, at 0 if need be, so the bar never loses track of what is being shown.
 */
export function categoryChips(
  counts: LibraryCategories,
  selected: LibraryCategory | undefined,
): Chip[] {
  const chips: Chip[] = [{ category: undefined, label: "全部", count: counts.total }];
  if (counts.active > 0 || selected === "active")
    chips.push({
      category: "active",
      label: "处理中",
      count: counts.active,
      icon: "progress_activity",
    });
  if (counts.failed > 0 || selected === "failed")
    chips.push({ category: "failed", label: "失败", count: counts.failed, icon: "error" });
  for (const { tag, count } of counts.tags) chips.push({ category: tag, label: tag, count });
  if (selected?.startsWith("#") && !counts.tags.some((t) => t.tag === selected))
    chips.push({ category: selected, label: selected, count: 0 });
  if ((counts.untagged > 0 && counts.tags.length > 0) || selected === "untagged")
    chips.push({ category: "untagged", label: "未分类", count: counts.untagged });
  return chips;
}

/** The counts without videos whose delete is still undoable (each counted once). */
export function withoutDeleted(
  counts: LibraryCategories,
  deleted: readonly Pick<VideoSummary, "title" | "transcript" | "notes">[],
): LibraryCategories {
  if (deleted.length === 0) return counts;
  const tags = new Map(counts.tags.map((t) => [t.tag, t.count]));
  let { total, active, failed, untagged } = counts;
  for (const video of deleted) {
    total -= 1;
    if (isProcessing(video)) active -= 1;
    if (hasFailed(video)) failed -= 1;
    const own = new Set(splitHashtags(video.title).tags);
    if (own.size === 0) untagged -= 1;
    for (const tag of own) tags.set(tag, (tags.get(tag) ?? 0) - 1);
  }
  const floor = (n: number) => Math.max(0, n);
  return {
    total: floor(total),
    active: floor(active),
    failed: floor(failed),
    untagged: floor(untagged),
    // Same order as the server's; a tag left with no videos drops out.
    tags: counts.tags
      .map(({ tag }) => ({ tag, count: tags.get(tag) ?? 0 }))
      .filter((t) => t.count > 0),
  };
}

// ---------------------------------------------------------------- hashtags under a title

/**
 * At most three of a title's hashtags, the rest as a count. The selected one is always among the
 * three, so a card in a tag's category shows why it is there.
 */
export function shownTags(
  tags: readonly string[],
  selected: LibraryCategory | undefined,
): { shown: string[]; rest: string[] } {
  const unique = [...new Set(tags)];
  let shown = unique.slice(0, 3);
  if (selected !== undefined && unique.includes(selected) && !shown.includes(selected))
    shown = [...unique.slice(0, 2), selected];
  return { shown, rest: unique.filter((t) => !shown.includes(t)) };
}
