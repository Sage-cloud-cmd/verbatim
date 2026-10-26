// What a series looks like on the page: its card in the library, its parts' places and states,
// its overview, which part is being read, and the parts before and after one. Pure, so the rules
// can be tested.
import type {
  SeriesDetail,
  SeriesOverview,
  SeriesRef,
  SeriesSummary,
  VideoSummary,
} from "@verbatim/contract";
import { splitHashtags } from "@verbatim/core";

/** A length as people say it: 「1 小时 23 分」, 「45 分钟」; empty when not known. */
export function formatLength(ms: number | null): string {
  if (ms === null) return "";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "不到 1 分钟";
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`;
}

/** How many parts the series has: as the source says, and never fewer than are in the library. */
export const partsCount = (s: Pick<SeriesSummary, "partsTotal" | "parts">): number =>
  Math.max(s.partsTotal ?? 0, s.parts.inLibrary);

/**
 * The progress line of a series' card: 「已转 2 / 9 节」 with a bar while not every part is
 * transcribed (and how many failed, when any did), 「9 节」 once all are.
 */
export function seriesProgress(s: Pick<SeriesSummary, "partsTotal" | "parts">): {
  text: string;
  /** 「1 节失败」, said after the text in the colour of failure; null when none failed. */
  failed: string | null;
  /** The share transcribed, 0 to 1; null once all are. */
  bar: number | null;
} {
  const total = partsCount(s);
  const { ready, failed } = s.parts;
  if (ready >= total) return { text: `${total} 节`, failed: null, bar: null };
  return {
    text: `已转 ${ready} / ${total} 节`,
    failed: failed > 0 ? `${failed} 节失败` : null,
    bar: total === 0 ? 0 : ready / total,
  };
}

/** A part's name: its title without the hashtags at its end (the series' own tag among them). */
export function partName(title: string): string {
  return splitHashtags(title).text.trim() || title.trim() || "（无标题）";
}

/** What the contents say by a part that needs a look: quiet while it is worked on, alert when stuck. */
export type PartFlag = { tone: "quiet" | "alert"; label: string };

/**
 * The mark by a part in the contents. A part that is done (transcribed, with notes) has none, so
 * the few that need attention stand out. No notes model set up is the whole library's matter,
 * said once by the overview, not on every part.
 */
export function partFlag(video: Pick<VideoSummary, "transcript" | "notes">): PartFlag | null {
  switch (video.transcript.state) {
    case "queued":
      return { tone: "quiet", label: "排队中" };
    case "fetching":
    case "transcribing":
      return { tone: "quiet", label: "转录中" };
    case "failed":
      return { tone: "alert", label: "转录失败" };
    case "ready":
      break;
  }
  switch (video.notes.state) {
    case "queued":
    case "generating":
      return { tone: "quiet", label: "写笔记中" };
    case "failed":
      return { tone: "alert", label: "笔记没写成" };
    case "none":
      return { tone: "alert", label: "没有笔记" };
    default:
      return null;
  }
}

/**
 * Renaming a video: what the field starts with, and the title it saves. A part of a series is
 * edited without its hashtags, and keeps them (its series' tag is its category) when saved.
 */
export function titleEdit(video: Pick<VideoSummary, "title" | "series">): {
  initial: string;
  /** Put after what was typed. */
  suffix: string;
} {
  if (!video.series) return { initial: video.title, suffix: "" };
  const { text, tags } = splitHashtags(video.title);
  return { initial: text, suffix: tags.length > 0 ? ` ${tags.join(" ")}` : "" };
}

/** What a part without notes says in their place, going by where it stands. */
export function partWithoutNotes(video: Pick<VideoSummary, "transcript" | "notes">): string {
  const t = video.transcript.state;
  if (t === "queued" || t === "fetching" || t === "transcribing") return "还在转录";
  if (t === "failed") return "转录失败";
  const n = video.notes.state;
  if (n === "queued" || n === "generating") return "正在写笔记";
  if (n === "failed") return "笔记没写成";
  return "还没有笔记";
}

export type OverviewView =
  | { kind: "hidden" }
  | { kind: "writing"; text: string }
  | { kind: "problem"; text: string; settings: boolean; rewrite: boolean }
  | { kind: "ready"; markdown: string; stale: boolean };

/**
 * The overview block. `noModel`: the person has no notes model set up (then a problem offers
 * 「去设置」).
 */
export function overviewView(
  overview: Pick<SeriesOverview, "state" | "markdown" | "stale" | "error">,
  noModel: boolean,
): OverviewView {
  switch (overview.state) {
    case "waiting":
    case "writing":
      return { kind: "writing", text: "正在写整套概览…" };
    case "none":
      return overview.error
        ? { kind: "problem", text: overview.error, settings: noModel, rewrite: false }
        : { kind: "hidden" };
    case "failed":
      return {
        kind: "problem",
        text: `概览没写成：${overview.error ?? "原因不明"}`,
        settings: noModel,
        rewrite: true,
      };
    case "ready":
      return overview.markdown
        ? { kind: "ready", markdown: overview.markdown, stale: overview.stale }
        : { kind: "hidden" };
  }
}

/**
 * The part being read: the last whose heading has reached the reading line (`top` is where each
 * heading is, from the top of the window), the first before any has, and the last once the page
 * cannot scroll further (a short last part never reaches the line).
 */
export function currentPart(
  sections: readonly { index: number; top: number }[],
  line: number,
  atEnd: boolean,
): number | null {
  const first = sections[0];
  if (!first) return null;
  if (atEnd) return sections.at(-1)?.index ?? first.index;
  let current = first.index;
  for (const section of sections) {
    if (section.top > line) break;
    current = section.index;
  }
  return current;
}

export type Neighbour = { id: string; index: number; name: string };

/**
 * The parts in the library before and after a video, in the series' order: a part not in the
 * library is passed over.
 */
export function neighbours(
  parts: readonly { index: number; video: Pick<VideoSummary, "id" | "title"> }[],
  videoId: string,
): { prev: Neighbour | null; next: Neighbour | null } {
  const ordered = [...parts].sort((a, b) => a.index - b.index);
  const at = ordered.findIndex((part) => part.video.id === videoId);
  if (at < 0) return { prev: null, next: null };
  const of = (part: (typeof ordered)[number] | undefined): Neighbour | null =>
    part ? { id: part.video.id, index: part.index, name: partName(part.video.title) } : null;
  return { prev: of(ordered[at - 1]), next: of(ordered[at + 1]) };
}

/** 「第 2 / 9 节」: a part's place, out of as many as the series is known to have. */
export function placeText(ref: SeriesRef, detail: SeriesDetail | undefined): string {
  const total = ref.total ?? (detail ? partsCount(detail.series) : null);
  return total === null ? `第 ${ref.index} 节` : `第 ${ref.index} / ${total} 节`;
}
