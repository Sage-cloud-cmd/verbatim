import { Link } from "@tanstack/react-router";
import type { SeriesSummary } from "@verbatim/contract";
import type { CSSProperties } from "react";
import { platformLabel, splitHashtags } from "../../lib/format";
import { formatLength, partsCount, seriesProgress } from "../series/view";
import { CoverImage } from "./Cover";

/**
 * A series in the library: one card for all its parts, drawn as a small stack, with how far
 * their transcripts have got. It opens the series' page.
 */
export function SeriesCard({ series }: { series: SeriesSummary }) {
  const to = { to: "/series/$id", params: { id: series.id } } as const;
  const title = splitHashtags(series.title).text || series.title;
  const progress = seriesProgress(series);
  const length = formatLength(series.durationMs);
  return (
    <article className="card card-series">
      <div className="card-stack">
        <div className="card-cover">
          <Link {...to} className="card-cover-link" tabIndex={-1}>
            <CoverImage url={series.coverUrl} />
            <span className="cover-chip cover-platform">合集 · {partsCount(series)} 节</span>
          </Link>
        </div>
      </div>
      <div className="card-text">
        <Link {...to} className="card-title" title={series.title}>
          {title || "（无标题）"}
        </Link>
        <span className="card-when">
          {platformLabel[series.platform]}
          {length ? ` · ${length}` : ""}
        </span>
        <div className="series-progress">
          {progress.bar !== null ? (
            <span
              className="series-bar"
              style={{ "--series-share": `${Math.round(progress.bar * 100)}%` } as CSSProperties}
            />
          ) : null}
          <span className="series-progress-text">
            {progress.text}
            {progress.failed ? <span className="series-failed"> · {progress.failed}</span> : null}
          </span>
        </div>
      </div>
    </article>
  );
}
