import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { formatTimestamp } from "@verbatim/core";
import { Fragment, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys } from "../../api/queries";
import { ErrorNote, TitleTags } from "../../components/common";
import { Icon } from "../../components/Icon";
import { platformLabel, splitHashtags } from "../../lib/format";
import { CoverImage } from "./Cover";

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

/**
 * Titles and transcripts at once. `typing` while the debounce has not caught up; `behind` while
 * the hits on hand are not for the term asked for (they stay up, dimmed, until its own arrive).
 */
export function useLibrarySearch(term: string) {
  const q = useDebounced(term.trim(), 300);
  const search = useQuery({
    queryKey: keys.search(q),
    queryFn: ({ signal }) => api("search", { query: { q, limit: 30 } }, { signal }),
    enabled: q.length > 0,
    staleTime: 30_000,
    // Coming back from a result finds the hits still there.
    gcTime: 30 * 60_000,
    placeholderData: keepPreviousData,
  });
  const typing = term.trim() !== q;
  return { q, typing, behind: typing || search.isPlaceholderData || search.isPending, search };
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

/** Two lines at most; trailing hashtags quieter than the words. */
function HitTitle({ title, term }: { title: string; term: string }) {
  const { text, tags } = splitHashtags(title);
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
 * are not searched for.
 */
export function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const composing = useRef(false);
  // The URL's term changed by other means (back, forward, a link): the box follows.
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (value !== text.trim()) setText(value);
  }

  function clear() {
    setText("");
    onChange("");
  }

  return (
    <div className="search" data-active={text.trim() !== ""}>
      <Icon name="search" />
      <label className="sr-only" htmlFor="library-search">
        搜索标题和转录
      </label>
      <input
        id="library-search"
        type="search"
        placeholder="搜索标题和转录内容"
        value={text}
        maxLength={200}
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

export function SearchResults({
  search: { q, typing, behind, search },
}: {
  search: LibrarySearch;
}) {
  // The last hits stay on screen, dimmed, until those for the term now asked for arrive.
  const hits = search.data?.hits;
  return (
    <section className="list hits" aria-label="搜索结果" aria-busy={behind}>
      {search.isError && !typing ? (
        <div className="list-line">
          <ErrorNote message={describeError(search.error)} onRetry={() => void search.refetch()} />
        </div>
      ) : !hits || (hits.length === 0 && behind) ? (
        <p className="list-line loading">搜索中…</p>
      ) : hits.length === 0 ? (
        <p className="list-line list-quiet">没有找到「{q}」。</p>
      ) : (
        hits.map((hit) => (
          <Link
            key={`${hit.videoId}-${hit.match}-${hit.startMs ?? "title"}`}
            to="/videos/$id"
            params={{ id: hit.videoId }}
            search={hit.startMs === null ? {} : { t: hit.startMs }}
            className="hit"
          >
            <span className="hit-cover">
              <CoverImage url={hit.coverUrl} />
            </span>
            <span className="hit-body">
              <HitTitle title={hit.title} term={q} />
              <span className="hit-meta">
                <span>{platformLabel[hit.platform]}</span>
                <span className="hit-at">
                  {hit.startMs !== null ? formatTimestamp(hit.startMs) : "标题"}
                </span>
              </span>
              {hit.match === "transcript" ? (
                <span className="hit-snippet">
                  <Highlight text={hit.snippet} term={q} />
                </span>
              ) : null}
            </span>
          </Link>
        ))
      )}
    </section>
  );
}
