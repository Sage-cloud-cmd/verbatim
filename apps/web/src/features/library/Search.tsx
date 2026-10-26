import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { SearchHit, SearchResult } from "@verbatim/contract";
import { formatTimestamp } from "@verbatim/core";
import { Fragment, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys } from "../../api/queries";
import { ErrorNote, TitleTags } from "../../components/common";
import { Icon } from "../../components/Icon";
import { platformLabel, splitHashtags } from "../../lib/format";
import { CoverImage } from "./Cover";
import {
  groupHits,
  type HitGroup,
  linesInAll,
  nextPageBrings,
  videoCount,
  withLines,
} from "./searchGroups";
import { useLoadMoreInView } from "./useLoadMoreInView";

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

const PAGE_SIZE = 30;

const hitKey = (hit: SearchHit) => `${hit.videoId}-${hit.match}-${hit.startMs ?? "title"}`;

/**
 * Every page loaded so far as one list, grouped by video, and how many hits the server has in
 * all (the last page's word: the library may have changed since the first), with its count per
 * video when it gave one, and what the next page would bring.
 */
function collect(pages: SearchResult[]) {
  const seen = new Set<string>();
  const hits = pages
    .flatMap((page) => page.hits)
    // Pages are cut by position: a video added in between can show the same hit twice.
    .filter((hit) => !seen.has(hitKey(hit)) && seen.add(hitKey(hit)));
  const videos = pages.findLast((page) => page.videos !== undefined)?.videos;
  const groups = groupHits(hits, videos);
  const total = Math.max(hits.length, pages.at(-1)?.total ?? 0);
  return {
    hits,
    groups,
    total,
    videos: videoCount(groups, videos),
    counted: videos !== undefined,
    brings: nextPageBrings(pages, groups, videos),
  };
}

/** The most of one video's lines asked for at once when its row is opened (the server's most). */
const VIDEO_PAGE_SIZE = 50;

/**
 * The rest of one video's matching lines, asked for when its row is opened while some of them
 * are not loaded: the library's pages take turns across videos, so 加载更多 would bring them a
 * few at a time between other videos' lines.
 */
function useVideoLines(q: string, videoId: string, wanted: boolean) {
  return useInfiniteQuery({
    queryKey: [...keys.search(q), { videoId }],
    queryFn: ({ signal, pageParam }) =>
      api(
        "search",
        { query: { q, videoId, limit: VIDEO_PAGE_SIZE, cursor: pageParam } },
        { signal },
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    select: (data) => data.pages.flatMap((page) => page.hits),
    enabled: wanted,
    staleTime: 30_000,
    gcTime: 30 * 60_000,
  });
}

/**
 * A term this short is not searched while it is typed: across the whole library one character
 * matches nearly everything and costs the server the most, and the second character usually
 * follows at once (a Chinese input method gives whole words anyway). Enter searches it all the
 * same.
 */
const TYPED_MIN_CHARS = 2;

/**
 * Titles and transcripts at once, a page of hits at a time. `asked`: the term the person pressed
 * Enter on, searched however short. `typing` while the debounce has not caught up; `behind`
 * while the hits on hand are not for the term asked for (they stay up, dimmed, until its own
 * arrive); `tooShort` while the term waits for a second character or Enter.
 */
export function useLibrarySearch(term: string, asked: string | null = null) {
  const q = useDebounced(term.trim(), 300);
  const enabled = q.length > 0 && (Array.from(q).length >= TYPED_MIN_CHARS || asked === q);
  const search = useInfiniteQuery({
    queryKey: keys.search(q),
    queryFn: ({ signal, pageParam }) =>
      api("search", { query: { q, limit: PAGE_SIZE, cursor: pageParam } }, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    select: (data) => collect(data.pages),
    enabled,
    staleTime: 30_000,
    // Coming back from a result finds the hits still there.
    gcTime: 30 * 60_000,
    placeholderData: keepPreviousData,
  });
  const typing = term.trim() !== q;
  // Hits for this very term, searched before (Enter, then back from a result), still count.
  const tooShort =
    q.length > 0 && !enabled && !typing && (search.isPlaceholderData || !search.data);
  return {
    q,
    typing,
    tooShort,
    behind: typing || search.isPlaceholderData || search.isPending,
    search,
  };
}
export type LibrarySearch = ReturnType<typeof useLibrarySearch>;

function Highlight({ text, term }: { text: string; term: string }) {
  if (!term) return <>{text}</>;
  const lower = text.toLowerCase();
  const needle = term.toLowerCase();
  const parts: { text: string; hit: boolean }[] = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, from)) {
    if (at > from) parts.push({ text: text.slice(from, at), hit: false });
    parts.push({ text: text.slice(at, at + needle.length), hit: true });
    from = at + needle.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from), hit: false });
  return (
    <>
      {parts.map((p, i) =>
        p.hit ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are positional and never reorder
          <mark key={i}>{p.text}</mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are positional and never reorder
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}

/** Two lines at most; trailing hashtags quieter than the words (a part of a series has none). */
function HitTitle({ title, term, part }: { title: string; term: string; part: boolean }) {
  const split = splitHashtags(title);
  const text = split.text;
  // A part of a series is named without its hashtags; its series is said on the next line.
  const tags = part ? [] : split.tags;
  return (
    <span className="hit-title" title={title}>
      <Highlight text={text} term={term} />
      <TitleTags tags={tags} render={(tag) => <Highlight text={tag} term={term} />} />
    </span>
  );
}

/**
 * `value` is the term in the URL; `onChange` puts a new one there. What is being typed is the
 * box's own: letters of an unfinished composition (pinyin on its way to characters) stay here and
 * are not searched for. `onSubmit`: Enter was pressed on this text (a search however short).
 */
export function SearchBox({
  value,
  onChange,
  onSubmit,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit?: (v: string) => void;
}) {
  const [text, setText] = useState(value);
  const composing = useRef(false);
  // The URL's term changed by other means (back, forward, a link): the box follows.
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (value !== text.trim()) setText(value);
  }

  const input = useRef<HTMLInputElement>(null);

  // Clearing is for typing something else: the cursor stays in the box.
  function clear() {
    setText("");
    onChange("");
    input.current?.focus();
  }

  return (
    <div className="search" data-active={text.trim() !== ""}>
      <Icon name="search" />
      <label className="sr-only" htmlFor="library-search">
        搜索标题和转录
      </label>
      <input
        ref={input}
        id="library-search"
        type="search"
        enterKeyHint="search"
        placeholder="搜索标题和转录内容"
        value={text}
        maxLength={200}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          // The Enter that picks a pinyin candidate (Safari sends it with keyCode 229, after
          // the composition has ended) is not a search.
          if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
          onSubmit?.(e.currentTarget.value);
          // On a phone this closes the keyboard, so the results are not left behind it.
          e.currentTarget.blur();
        }}
        onChange={(e) => {
          setText(e.target.value);
          // Browsers differ in whether the last input of a composition comes before its end.
          const unfinished = composing.current || (e.nativeEvent as InputEvent).isComposing;
          if (!unfinished) onChange(e.target.value);
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(e) => {
          composing.current = false;
          setText(e.currentTarget.value);
          onChange(e.currentTarget.value);
        }}
      />
      {text ? (
        <button
          type="button"
          className="search-clear"
          aria-label="清除"
          title="清除"
          onClick={clear}
        >
          <Icon name="close" />
        </button>
      ) : null}
    </div>
  );
}

type Found = ReturnType<typeof collect>;

/**
 * How many hits there are and from how many videos (the server counts both). From a server that
 * does not count per video: 「前 30 条，共 120 条」 while the hits loaded are not all of them, and
 * the videos only once every hit is loaded.
 */
function countOf(found: Found, complete: boolean): string {
  const shown = found.hits.length;
  const partly = !found.counted && found.total > shown;
  const hits = partly ? `前 ${shown} 条，共 ${found.total} 条` : `${found.total} 条`;
  if (!found.counted && !complete) return hits;
  const { count, atLeast } = found.videos;
  return `${hits}，来自${atLeast ? "至少 " : " "}${count} 个视频`;
}

/** What 加载更多 says it would add: more videos, when the server says how many there are. */
function moreOf(found: Found): string {
  if (!found.counted) return `已显示 ${found.hits.length} / ${found.total} · 加载更多`;
  const { count, atLeast } = found.videos;
  const shown = found.groups.length;
  return atLeast
    ? `已显示 ${shown} 个视频 · 加载更多`
    : `已显示 ${shown} / ${count} 个视频 · 加载更多`;
}

/**
 * One video's row: its cover and title, how many matches it has, and its lines (the first few
 * until opened). Opened while some of its lines are not loaded, it asks for them itself.
 */
function HitRow({
  group,
  q,
  open,
  onToggle,
}: {
  group: HitGroup;
  q: string;
  open: boolean;
  onToggle: () => void;
}) {
  const video = { to: "/videos/$id", params: { id: group.videoId } } as const;
  const inAll = linesInAll(group);
  const rest = useVideoLines(q, group.videoId, open && group.lines.length < inAll);
  const lines = open ? withLines(group, rest.data ?? []) : group.firstLines;
  // Not loaded yet: lines the server counts that the page does not have.
  const missing = Math.max(0, inAll - lines.length);
  return (
    <article className="hit">
      {/* The title is the same link, for keyboards and screen readers. */}
      <Link {...video} className="hit-cover" tabIndex={-1} aria-hidden="true">
        <CoverImage url={group.coverUrl} />
      </Link>
      <div className="hit-body">
        <Link {...video} className="hit-head">
          <HitTitle title={group.title} term={q} part={Boolean(group.series)} />
        </Link>
        {group.series ? (
          <Link
            to="/series/$id"
            params={{ id: group.series.id }}
            className="hit-series"
            title={group.series.title}
          >
            {splitHashtags(group.series.title).text || group.series.title} · 第 {group.series.index}{" "}
            节
          </Link>
        ) : null}
        <span className="hit-meta">
          <span>{platformLabel[group.platform]}</span>
          <span>{group.count} 处</span>
          {group.titleMatch ? <span className="hit-at">标题</span> : null}
        </span>
        {lines.length > 0 ? (
          <ul className="hit-lines">
            {lines.map((line) => (
              <li key={line.startMs}>
                <Link {...video} search={{ t: line.startMs }} className="hit-line">
                  <span className="hit-at">{formatTimestamp(line.startMs)}</span>
                  <span className="hit-snippet">
                    <Highlight text={line.snippet} term={q} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
        {open ? (
          <div className="hit-more-row">
            {missing === 0 ? null : rest.isFetching ? (
              <span className="hit-more-note">正在加载其余 {missing} 处…</span>
            ) : rest.isError ? (
              <button type="button" className="hit-more" onClick={() => void rest.refetch()}>
                其余 {missing} 处没加载出来 · 点一下再试
              </button>
            ) : rest.hasNextPage ? (
              <button type="button" className="hit-more" onClick={() => void rest.fetchNextPage()}>
                还有 {missing} 处没加载 · 加载
              </button>
            ) : null}
            <button type="button" className="hit-more" aria-expanded={true} onClick={onToggle}>
              收起
            </button>
          </div>
        ) : inAll > lines.length ? (
          <button type="button" className="hit-more" aria-expanded={false} onClick={onToggle}>
            还有 {inAll - lines.length} 处 · 展开
          </button>
        ) : null}
      </div>
    </article>
  );
}

/** The heading, one row per video with its matching lines, and 加载更多 while the server has more. */
export function SearchResults({
  search: { q, typing, tooShort, behind, search },
}: {
  search: LibrarySearch;
}) {
  // The last hits stay on screen, dimmed, until those for the term now asked for arrive.
  const found = search.data;
  const hits = found?.hits;
  // A count for the term before this one would be a wrong one.
  const counted = behind || !found ? null : found;
  // The rows opened to all their lines, for this term only: a new search starts closed.
  const [opened, setOpened] = useState<{ q: string; ids: ReadonlySet<string> }>({
    q: "",
    ids: new Set(),
  });
  const isOpen = (id: string) => opened.q === q && opened.ids.has(id);
  const toggle = (id: string) =>
    setOpened((prev) => {
      const ids = new Set(prev.q === q ? prev.ids : []);
      if (!ids.delete(id)) ids.add(id);
      return { q, ids };
    });
  // By itself only while the next page would bring another video's row: when it would only add
  // lines to the rows shown (they stay folded), it waits to be asked.
  const more = useLoadMoreInView<HTMLButtonElement>(
    counted?.brings.rows === true &&
      search.hasNextPage &&
      !search.isFetchingNextPage &&
      !search.isFetchNextPageError,
    () => void search.fetchNextPage(),
  );
  return (
    <>
      <h2 className="eyebrow shelf-label">
        搜索结果{counted ? ` · ${countOf(counted, !search.hasNextPage)}` : ""}
      </h2>
      <section className="list hits" aria-label="搜索结果" aria-busy={behind}>
        {tooShort ? (
          <p className="list-line list-quiet">再输入一个字，或按回车搜索「{q}」。</p>
        ) : search.isError && !typing && !hits ? (
          <div className="list-line">
            <ErrorNote
              message={describeError(search.error)}
              onRetry={() => void search.refetch()}
            />
          </div>
        ) : !hits || (hits.length === 0 && behind) ? (
          <p className="list-line loading">搜索中…</p>
        ) : hits.length === 0 ? (
          <p className="list-line list-quiet">没有找到「{q}」。</p>
        ) : (
          found?.groups.map((group) => (
            <HitRow
              key={group.videoId}
              group={group}
              q={q}
              open={isOpen(group.videoId)}
              onToggle={() => toggle(group.videoId)}
            />
          ))
        )}
      </section>
      {/* Every video has its row: what is left are more of their lines, each row's own 展开. */}
      {counted && search.hasNextPage && counted.brings.videos ? (
        <div className="list-more">
          <button
            ref={more}
            type="button"
            className="btn btn-card"
            onClick={() => void search.fetchNextPage()}
            disabled={search.isFetchingNextPage}
          >
            {search.isFetchingNextPage
              ? "加载中…"
              : search.isFetchNextPageError
                ? "没加载出来 · 点一下再试"
                : moreOf(counted)}
          </button>
        </div>
      ) : null}
    </>
  );
}
