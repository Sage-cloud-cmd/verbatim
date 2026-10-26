// On the page of a video that is part of a series: where it stands in the series (above its
// title), and the parts before and after it (below its text).
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { SeriesRef } from "@verbatim/contract";
import { seriesQuery } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { splitHashtags } from "../../lib/format";
import { neighbours, placeText } from "./view";

/** The series as the page of one of its parts reads it: held a while, not followed. */
const heldSeries = (id: string) => ({
  ...seriesQuery(id),
  refetchInterval: false as const,
  staleTime: 5 * 60_000,
});

/** 「合集标题 › 第 2 / 9 节」; the title leads to the series' page. */
export function SeriesTrail({ series }: { series: SeriesRef }) {
  // Only asked when the reference does not say how many parts there are.
  const detail = useQuery({ ...heldSeries(series.id), enabled: series.total === null }).data;
  return (
    <nav className="series-trail" aria-label="所在合集">
      <Link to="/series/$id" params={{ id: series.id }} className="series-trail-title">
        {splitHashtags(series.title).text || series.title}
      </Link>
      <Icon name="chevron_right" />
      <span className="series-trail-at tabular">{placeText(series, detail)}</span>
    </nav>
  );
}

/** 「‹ 上一节」「下一节 ›」 by the series' order, passing over parts not in the library. */
export function SeriesSteps({ videoId, series }: { videoId: string; series: SeriesRef }) {
  const detail = useQuery(heldSeries(series.id)).data;
  if (!detail) return null;
  const { prev, next } = neighbours(detail.parts, videoId);
  if (!prev && !next) return null;
  return (
    <nav className="series-steps" aria-label="上一节和下一节">
      {prev ? (
        <Link to="/videos/$id" params={{ id: prev.id }} className="series-step" data-dir="prev">
          <Icon name="chevron_left" />
          <span className="series-step-text">
            <span className="series-step-at tabular">第 {prev.index} 节</span>
            <span className="series-step-name">{prev.name}</span>
          </span>
        </Link>
      ) : (
        <span />
      )}
      {next ? (
        <Link to="/videos/$id" params={{ id: next.id }} className="series-step" data-dir="next">
          <span className="series-step-text">
            <span className="series-step-at tabular">第 {next.index} 节</span>
            <span className="series-step-name">{next.name}</span>
          </span>
          <Icon name="chevron_right" />
        </Link>
      ) : null}
    </nav>
  );
}
