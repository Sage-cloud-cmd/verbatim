import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { limitsQuery, videosQuery } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { Composer } from "../../features/library/Composer";
import { usePendingDeletes } from "../../features/library/deleteQueue";
import { SearchBox, SearchResults, useLibrarySearch } from "../../features/library/Search";
import { VideoList } from "../../features/library/VideoList";
import "../../features/library/library.css";

export const Route = createFileRoute("/_app/")({
  component: LibraryPage,
});

function LibraryPage() {
  const limits = useQuery(limitsQuery).data;
  const list = useInfiniteQuery(videosQuery);
  const pendingDeletes = usePendingDeletes();
  const [term, setTerm] = useState("");
  const search = useLibrarySearch(term);

  const videos = list.data?.pages.flatMap((p) => p.items) ?? [];
  const activeJobs = videos.filter((v) =>
    ["queued", "fetching", "transcribing"].includes(v.transcript.state),
  ).length;
  const shown = videos.filter((v) => !pendingDeletes.has(v.id)).length;
  const empty = list.isSuccess && shown === 0;
  const searching = term.trim() !== "";
  const hits = search.typing ? undefined : search.search.data?.hits.length;

  return (
    <main className="library">
      <header className="library-head">
        <h1>视频库</h1>
        {list.isSuccess && shown > 0 ? (
          <span className="tabular">
            {shown}
            {list.hasNextPage ? "+" : ""} 个视频
          </span>
        ) : null}
      </header>

      <Composer limits={limits} activeJobs={activeJobs} />

      {empty && !searching ? (
        <div className="library-empty">
          <span className="library-empty-icon">
            <Icon name="video_library" />
          </span>
          <p className="library-empty-title">还没有视频。</p>
          <p className="library-empty-body">
            粘贴一个 B 站或公开音视频链接，或者上传本地文件开始。
          </p>
        </div>
      ) : (
        <>
          <div className="library-bar">
            <h2 className="eyebrow">
              {searching ? `搜索结果${hits === undefined ? "" : ` · ${hits} 条`}` : "全部视频"}
            </h2>
            <SearchBox value={term} onChange={setTerm} />
          </div>
          {searching ? (
            <SearchResults search={search} />
          ) : (
            <VideoList maxActive={limits?.maxActiveJobsPerUser} />
          )}
        </>
      )}
    </main>
  );
}
