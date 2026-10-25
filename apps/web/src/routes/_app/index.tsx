import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import type { LibraryCategory, LibrarySort } from "@verbatim/contract";
import { useRef, useState } from "react";
import { limitsQuery, loadLibrary, videosQuery } from "../../api/queries";
import { CategoryBar, useLibraryCounts } from "../../features/library/Categories";
import { Composer } from "../../features/library/Composer";
import { GettingStarted } from "../../features/library/GettingStarted";
import { SearchBox, SearchResults, useLibrarySearch } from "../../features/library/Search";
import { parseLibrarySearch } from "../../features/library/shelf";
import { VideoList } from "../../features/library/VideoList";
import { useMediaQuery, useReducedMotion } from "../../lib/useMediaQuery";
import { useTitle } from "../../lib/useTitle";
import "../../features/library/library.css";

export const Route = createFileRoute("/_app/")({
  // The category, the order and the search term live in the URL, so a reload or going back
  // keeps them.
  validateSearch: parseLibrarySearch,
  // What the page reads is asked for as soon as the route is known, also while it is only being
  // got ready (signing in, a pointer resting on a link here), not when the page first draws.
  loaderDeps: ({ search: { category, sort } }) => ({ category, sort }),
  loader: ({ context, deps }) => {
    loadLibrary(context.queryClient, deps.category, deps.sort ?? "newest");
  },
  component: LibraryPage,
});

function LibraryPage() {
  const { category, sort = "newest", q: term = "" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const limits = useQuery(limitsQuery).data;
  const counts = useLibraryCounts();
  const list = useInfiniteQuery(videosQuery(category, sort));
  // The term Enter was pressed on: searched however short (a single character is not, as typed).
  const [asked, setAsked] = useState<string | null>(null);
  const search = useLibrarySearch(term, asked);
  const phone = useMediaQuery("(max-width: 719px)");
  const reduced = useReducedMotion();
  const bar = useRef<HTMLDivElement>(null);

  // Only what this list has loaded; the server has the last word on the limit.
  const activeJobs = (list.data?.pages ?? [])
    .flatMap((p) => p.items)
    .filter((v) => ["queued", "fetching", "transcribing"].includes(v.transcript.state)).length;
  const empty = counts?.total === 0;
  const searching = term !== "";
  useTitle(searching ? `搜索「${term}」` : "视频库");

  // Like the filters, typing replaces the history entry: going back leaves the library, and
  // coming back to it from a result finds the term and its hits again.
  function setTerm(next: string) {
    const q = next.trim();
    if (q === term) return;
    void navigate({
      to: "/",
      search: (prev) => ({ ...prev, q: q === "" ? undefined : q }),
      replace: true,
      resetScroll: false,
    });
  }

  // Filters replace the history entry: going back leaves the library instead of undoing a chip.
  function pick(next: LibraryCategory | undefined) {
    void navigate({
      to: "/",
      search: (prev) => ({ ...prev, category: next }),
      replace: true,
      resetScroll: false,
    });
  }
  function order(next: LibrarySort) {
    void navigate({
      to: "/",
      search: (prev) => ({ ...prev, sort: next === "newest" ? undefined : next }),
      replace: true,
      resetScroll: false,
    });
  }
  // A hashtag picked on a card far down the page: bring the bar with its chip back into view.
  function pickTag(tag: string) {
    pick(tag as LibraryCategory);
    bar.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }

  const searchBox =
    empty && !searching ? null : (
      <SearchBox
        value={term}
        onChange={setTerm}
        onSubmit={(value) => {
          setTerm(value);
          setAsked(value.trim());
        }}
      />
    );

  return (
    <main className="library">
      <header className="library-head">
        <div className="library-title">
          <h1>视频库</h1>
          {counts && counts.total > 0 ? (
            <span className="tabular">{counts.total} 个视频</span>
          ) : null}
        </div>
        {phone ? null : searchBox}
      </header>

      <Composer limits={limits} activeJobs={activeJobs} />
      {phone ? searchBox : null}

      {empty && !searching ? (
        <div className="library-empty">
          <div className="library-empty-covers" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <p className="library-empty-title">还没有视频。</p>
          <p className="library-empty-body">
            {phone
              ? "填好 Key 就能开始：粘贴链接，或者上传手机里的视频和录屏。"
              : "做完下面三步就能开始；B 站链接和本地文件只要第一步。"}
          </p>
          <GettingStarted />
        </div>
      ) : searching ? (
        <div className="shelf">
          <SearchResults search={search} />
        </div>
      ) : (
        <div className="shelf">
          {counts ? (
            <CategoryBar
              ref={bar}
              counts={counts}
              selected={category}
              sort={sort}
              onPick={pick}
              onSort={order}
            />
          ) : (
            // The counts come a beat after the cards: their place is kept, so the cards do not
            // drop by a bar's height when they arrive.
            <div className="cats cats-reserve" aria-hidden="true" />
          )}
          <VideoList
            maxActive={limits?.maxActiveJobsPerUser}
            category={category}
            sort={sort}
            onPickTag={pickTag}
            onShowAll={() => pick(undefined)}
          />
        </div>
      )}
    </main>
  );
}
