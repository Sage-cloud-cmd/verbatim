// After one part of a Bilibili video of several parts went in: a line under the composer that
// offers the rest, and says what adding them came to.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { BilibiliParts, BilibiliPartsImport, VideoSummary } from "@verbatim/contract";
import { useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { addVideos } from "../../api/lists";
import { applySummary } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { toast } from "../../components/toast";
import {
  type Added,
  importOutcome,
  isBilibiliVideo,
  type Offer,
  type Outcome,
  offerText,
  restLabel,
  seriesCategory,
  seriesOffer,
} from "./series";

type Held = {
  pageUrl: string;
  added: Added;
  /** The parts as last read: what the lists are told about after 「也加上」. */
  parts: BilibiliParts["parts"];
  tag: string | null;
  offer: Offer;
  outcome: Outcome | null;
};

export type Series = ReturnType<typeof useSeries>;

export function useSeries() {
  const client = useQueryClient();
  const [held, setHeld] = useState<Held | null>(null);
  /** Which video the line is about: an answer for an earlier one is dropped. */
  const asked = useRef(0);

  /** A link went in: the line about the last one goes, and a Bilibili video's parts are read. */
  function follow(video: VideoSummary, reused: boolean) {
    const ask = ++asked.current;
    setHeld(null);
    if (!isBilibiliVideo(video) || video.sourceUrl === null) return;
    const pageUrl = video.sourceUrl;
    const added = { id: video.id, reused };
    api("listBilibiliParts", { query: { pageUrl } }).then(
      (list) => {
        if (ask !== asked.current) return;
        const offer = seriesOffer(list, added);
        if (offer)
          setHeld({ pageUrl, added, parts: list.parts, tag: list.tag, offer, outcome: null });
      },
      // Only an offer: without the list there is nothing to say.
      () => undefined,
    );
  }

  /** Folds the parts that went in into the lists the page holds, as a single submit does. */
  function fold(before: Held["parts"], result: BilibiliPartsImport) {
    const known = new Map(before.map((part) => [part.p, part.video]));
    const fresh: VideoSummary[] = [];
    for (const part of result.parts) {
      if (!part.video) continue;
      const was = known.get(part.p);
      if (!was) fresh.push(part.video);
      else if (was.transcript.state !== part.video.transcript.state)
        applySummary(client, part.video);
    }
    addVideos(client, fresh);
  }

  const adding = useMutation({
    mutationFn: ({ pageUrl }: { pageUrl: string; ask: number; before: Held["parts"] }) =>
      api("importBilibiliParts", { body: { pageUrl } }),
    onSuccess: (result, { ask, before }) => {
      fold(before, result);
      if (ask !== asked.current) return;
      setHeld(
        (now) =>
          now && {
            ...now,
            parts: result.parts,
            tag: result.tag,
            outcome: importOutcome(result, now.added),
          },
      );
    },
    onError: (e) => toast.error(describeError(e)),
  });

  function addRest() {
    if (!held || adding.isPending) return;
    adding.mutate({ pageUrl: held.pageUrl, ask: asked.current, before: held.parts });
  }

  function dismiss() {
    asked.current++;
    setHeld(null);
  }

  return { held, follow, addRest, dismiss, adding: adding.isPending };
}

export function SeriesOffer({ series }: { series: Series }) {
  const { held, adding } = series;
  if (!held) return null;
  const { offer, outcome } = held;
  const rest = outcome ? outcome.rest : offer.rest;
  // Once added, 查看 opens the series' page (from a server that does not say, its category).
  const seriesId = held.parts.find((part) => part.video?.series)?.video?.series?.id ?? null;
  const category = outcome && seriesId === null ? seriesCategory(held.tag) : null;
  return (
    <div className="note series-note" role="status">
      <Icon name="list" />
      <span className="note-text">{outcome ? outcome.text : offerText(offer)}</span>
      <span className="series-actions">
        {rest !== null ? (
          <button
            type="button"
            className="btn btn-card btn-sm"
            disabled={adding}
            onClick={series.addRest}
          >
            {adding ? "正在加入…" : restLabel(rest)}
          </button>
        ) : null}
        {outcome && seriesId ? (
          <Link to="/series/$id" params={{ id: seriesId }} className="btn btn-card btn-sm">
            查看
          </Link>
        ) : category ? (
          <Link to="/" search={{ category }} replace className="btn btn-card btn-sm">
            查看
          </Link>
        ) : null}
        <button
          type="button"
          className="series-close"
          aria-label="关闭"
          title="关闭"
          onClick={series.dismiss}
        >
          <Icon name="close" />
        </button>
      </span>
    </div>
  );
}
