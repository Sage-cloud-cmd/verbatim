import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { limitsQuery, videosQuery } from "../../api/queries";
import { Composer } from "../../features/library/Composer";
import { SearchBox, SearchResults } from "../../features/library/Search";
import { VideoList } from "../../features/library/VideoList";

export const Route = createFileRoute("/_app/")({
  component: LibraryPage,
});

function LibraryPage() {
  const limits = useQuery(limitsQuery).data;
  const list = useInfiniteQuery(videosQuery);
  const [term, setTerm] = useState("");
  const activeJobs =
    list.data?.pages
      .flatMap((p) => p.items)
      .filter((v) => ["queued", "fetching", "transcribing"].includes(v.transcript.state)).length ??
    0;

  return (
    <main className="page">
      <h1 className="sr-only">视频库</h1>
      <Composer limits={limits} activeJobs={activeJobs} />
      <div className="library-head">
        <h2>视频库</h2>
        <SearchBox value={term} onChange={setTerm} />
      </div>
      <SearchResults term={term} />
      {term.trim() ? null : <VideoList maxActive={limits?.maxActiveJobsPerUser} />}
    </main>
  );
}
