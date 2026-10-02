import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  LibraryCategories,
  LibraryCategory,
  LibrarySort,
  VideoSummary,
} from "@verbatim/contract";
import { type Ref, useEffect, useId, useRef } from "react";
import { categoriesQuery, keys, type ListPage } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { Menu, MenuItem } from "../../components/Menu";
import { useReducedMotion } from "../../lib/useMediaQuery";
import { usePendingDeletes } from "./deleteQueue";
import { categoryChips, sortLabel, withoutDeleted } from "./shelf";

const SORTS: readonly LibrarySort[] = ["newest", "oldest", "longest"];

/** A video the page still has cached: in a loaded list, or its detail. */
function cachedSummary(client: QueryClient, id: string): VideoSummary | undefined {
  for (const [, data] of client.getQueriesData<InfiniteData<ListPage>>({
    queryKey: keys.videoLists,
  })) {
    const found = data?.pages.flatMap((p) => p.items).find((v) => v.id === id);
    if (found) return found;
  }
  return client.getQueryData<VideoSummary>(keys.video(id));
}

/**
 * The category counts as the page shows them: videos deleted here are taken out at once, while
 * their delete can still be undone, and until counts fetched after the delete arrive.
 */
export function useLibraryCounts(): LibraryCategories | undefined {
  const queryClient = useQueryClient();
  const categories = useQuery(categoriesQuery);
  const pending = usePendingDeletes();
  if (!categories.data) return undefined;
  const deleted: VideoSummary[] = [];
  for (const [id, deletedAt] of pending) {
    if (deletedAt !== null && categories.dataUpdatedAt >= deletedAt) continue;
    const video = cachedSummary(queryClient, id);
    if (video) deleted.push(video);
  }
  return withoutDeleted(categories.data, deleted);
}

/** The chips that pick a category, and the sort menu at the right. */
export function CategoryBar({
  counts,
  selected,
  sort,
  onPick,
  onSort,
  ref,
}: {
  counts: LibraryCategories;
  selected: LibraryCategory | undefined;
  sort: LibrarySort;
  onPick: (category: LibraryCategory | undefined) => void;
  onSort: (sort: LibrarySort) => void;
  ref?: Ref<HTMLDivElement>;
}) {
  const chips = categoryChips(counts, selected);
  const scroller = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const reduced = useReducedMotion();
  const placed = useRef(false);

  // Bring the selected chip into view: a hashtag picked on a card can be far along the row.
  // Straight there when the page opens; gliding when the choice changes.
  useEffect(() => {
    const bar = scroller.current;
    const key = selected ?? "";
    const chip = [...(bar?.children ?? [])].find(
      (el): el is HTMLElement => el instanceof HTMLElement && el.dataset.key === key,
    );
    if (!bar || !chip) return;
    const outer = bar.getBoundingClientRect();
    const inner = chip.getBoundingClientRect();
    const behavior = reduced || !placed.current ? "auto" : "smooth";
    placed.current = true;
    if (inner.left < outer.left) bar.scrollBy({ left: inner.left - outer.left - 24, behavior });
    else if (inner.right > outer.right)
      bar.scrollBy({ left: inner.right - outer.right + 24, behavior });
  }, [selected, reduced]);

  return (
    <div className="cats" ref={ref}>
      <div className="cats-scroll" ref={scroller}>
        {chips.map((chip) => {
          const on = chip.category === selected;
          return (
            <button
              key={chip.category ?? ""}
              type="button"
              className="cat"
              data-key={chip.category ?? ""}
              aria-pressed={on}
              onClick={() => onPick(chip.category)}
            >
              {chip.icon ? <Icon name={chip.icon} /> : null}
              {chip.label}
              <span className="cat-n">{chip.count}</span>
            </button>
          );
        })}
      </div>
      <button
        ref={anchor}
        type="button"
        className="sort-btn"
        popoverTarget={menuId}
        title="排序"
        aria-label={`排序：${sortLabel[sort]}`}
      >
        <Icon name="swap_vert" />
        <span className="sort-btn-label">{sortLabel[sort]}</span>
      </button>
      <Menu id={menuId} anchor={anchor} className="menu-sort">
        {SORTS.map((option) => (
          <MenuItem key={option} checked={option === sort} onSelect={() => onSort(option)}>
            {sortLabel[option]}
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}
