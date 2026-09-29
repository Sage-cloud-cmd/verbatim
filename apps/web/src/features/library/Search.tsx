import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { formatTimestamp } from "@verbatim/core";
import { Fragment, useEffect, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys } from "../../api/queries";
import { ErrorNote, Loading } from "../../components/common";
import { platformLabel } from "../../lib/format";

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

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

export function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="search-box">
      <label className="sr-only" htmlFor="library-search">
        搜索标题和转录
      </label>
      <input
        id="library-search"
        type="search"
        placeholder="搜索标题和转录内容"
        value={value}
        maxLength={200}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function SearchResults({ term }: { term: string }) {
  const q = useDebounced(term.trim(), 300);
  const search = useQuery({
    queryKey: keys.search(q),
    queryFn: ({ signal }) => api("search", { query: { q, limit: 30 } }, { signal }),
    enabled: q.length > 0,
    staleTime: 30_000,
  });

  const typing = term.trim() !== q;
  if (!term.trim()) return null;
  return (
    <section className="search-results" aria-label="搜索结果">
      {typing || search.isPending ? <Loading label="搜索中…" /> : null}
      {search.isError ? (
        <ErrorNote message={describeError(search.error)} onRetry={() => void search.refetch()} />
      ) : null}
      {!typing && search.data && search.data.hits.length === 0 ? (
        <p className="muted">没有找到「{q}」。</p>
      ) : null}
      {search.data && search.data.hits.length > 0 ? (
        <ul className="hit-list">
          {search.data.hits.map((hit) => (
            <li key={`${hit.videoId}-${hit.match}-${hit.startMs ?? "title"}`}>
              <Link
                to="/videos/$id"
                params={{ id: hit.videoId }}
                search={hit.startMs === null ? {} : { t: hit.startMs }}
                className="hit"
              >
                <span className="hit-title">
                  <Highlight text={hit.title} term={q} />
                </span>
                <span className="muted small-text">
                  {platformLabel[hit.platform]}
                  {hit.startMs !== null ? ` · ${formatTimestamp(hit.startMs)}` : " · 标题"}
                </span>
                {hit.match === "transcript" ? (
                  <span className="hit-snippet">
                    <Highlight text={hit.snippet} term={q} />
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
