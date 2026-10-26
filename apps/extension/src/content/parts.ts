import type { BilibiliParts, VideoSummary } from "@verbatim/contract";
import type { VideoPage } from "../capture/pages";
import { NO_ANSWER } from "../lib/labels";
import { BUSY_MS, type Clock, createRefresher, IDLE_MS, retryDelay } from "../lib/refresh";
import { type Call, StaleExtension } from "./link";

// A Bilibili video in parts (分 P), beside the panel for the part on the page: how many parts there
// are, which of them Verbatim has, and handing them all over at once. No DOM here: the panel draws
// `state` whenever `changed` is called.

type BilibiliPage = Extract<VideoPage, { platform: "bilibili" }>;

export type PartsState = {
  /** How many parts the page's own video record lists; null until read (or unreadable). */
  count: number | null;
  /** The parts as Verbatim has them; null until the first answer. */
  list: BilibiliParts | null;
  /** Which the panel shows: the part on the page, or the list of all parts (选集). */
  view: "part" | "parts";
  /** The parts are being handed over. */
  importing: boolean;
  /** The last hand-over stopped at the person's queue limit: asking again goes on from there. */
  limitReached: boolean;
  /** Why the last hand-over failed. */
  importError: string | null;
  /** Why the last read of the list failed, while the list is shown; null once one succeeds. */
  problem: string | null;
  /** Parts (`p`) that were in the library, and had not failed, when this panel handed them over. */
  before: ReadonlySet<number>;
};

export type PartsDeps = {
  call: Call;
  clock: Clock;
  /** The page's video right now, as a supported video page or null. */
  page: () => VideoPage | null;
  /** Whether the panel is open on a page in view. */
  shown: () => boolean;
  changed: () => void;
  /** A request found the extension gone from under this page. */
  lost: () => void;
};

/** A Bilibili video that may have parts; a bangumi episode or any other page has none to list. */
function partsPage(page: VideoPage | null): BilibiliPage | null {
  return page?.platform === "bilibili" && (page.bvid !== null || page.aid !== null) ? page : null;
}

/** The video a page shows, whichever of its parts: the part on the page changes nothing else. */
function videoKey(page: BilibiliPage | null): string | null {
  if (!page) return null;
  return page.bvid !== null ? page.bvid.toLowerCase() : `av${page.aid}`;
}

const running = (video: Pick<VideoSummary, "transcript"> | null) => {
  const state = video?.transcript.state;
  return state === "queued" || state === "fetching" || state === "transcribing";
};

/** When to read the list again while it is shown: often while any part is under way. */
export function partsDelay(list: BilibiliParts): number {
  return list.parts.some((part) => running(part.video)) ? BUSY_MS : IDLE_MS;
}

/** The parts the library had (not failed) as a list said, and those already done after it. */
function heldBefore(list: BilibiliParts | null, after: BilibiliParts): Set<number> {
  const held = new Set<number>();
  for (const part of list?.parts ?? []) {
    if (part.video && part.video.transcript.state !== "failed") held.add(part.p);
  }
  // A part handed over just now cannot be done yet: one that is was there before.
  for (const part of after.parts) {
    if (part.video?.transcript.state === "ready") held.add(part.p);
  }
  return held;
}

/**
 * The parts of the page's Bilibili video. On each opening of the panel the page's own record says
 * how many parts there are (drawn at once) and the list is read once, for what the row offers; while
 * the 选集 view is shown on a page in view the list is read again at the shared rhythm
 * (`lib/refresh.ts`: every 3 seconds while a part is under way, else every 30).
 */
export function createParts(deps: PartsDeps) {
  const s: PartsState = {
    count: null,
    list: null,
    view: "part",
    importing: false,
    limitReached: false,
    importError: null,
    problem: null,
    before: new Set(),
  };
  let key = videoKey(partsPage(deps.page()));
  /** Bumped whenever the page shows another video: answers about the previous one are dropped. */
  let generation = 0;
  let dropped = new AbortController();
  /** Bumped when a hand-over ends: a list asked for before it is out of date. */
  let writes = 0;
  let countAsked = false;
  /** The list was read in this opening of the panel. */
  let listedOnce = false;
  let failures = 0;
  let stale = false;

  const refresher = createRefresher(tick, deps.clock);

  function due(): boolean {
    return !stale && key !== null && deps.shown() && (s.view === "parts" || !listedOnce);
  }

  async function tick(): Promise<number | null> {
    const page = partsPage(deps.page());
    if (!due() || !page) return null;
    const mine = generation;
    const seen = writes;
    try {
      const answer = await deps.call(
        { type: "bilibili_parts", pageUrl: page.pageUrl },
        { signal: dropped.signal },
      );
      if (mine !== generation) return null;
      if (seen !== writes) return 0;
      if (answer.ok) {
        failures = 0;
        listedOnce = true;
        s.list = answer.value;
        s.problem = null;
        deps.changed();
        return s.view === "parts" ? partsDelay(answer.value) : null;
      }
      failures++;
      // Beside the part on the page the row just keeps its first words; the list says why.
      if (s.view === "parts") s.problem = answer.message;
      deps.changed();
      if (answer.code === "unauthorized") return s.view === "parts" ? IDLE_MS : null;
      return s.view === "parts" || answer.transient ? retryDelay(failures) : null;
    } catch (error) {
      if (error instanceof StaleExtension) {
        goStale();
        return null;
      }
      if (mine !== generation) return null;
      failures++;
      return retryDelay(failures);
    }
  }

  async function readCount(page: BilibiliPage): Promise<void> {
    if (countAsked) return;
    countAsked = true;
    const mine = generation;
    try {
      const answer = await deps.call(
        { type: "bilibili_part_count", pageUrl: page.pageUrl },
        { signal: dropped.signal },
      );
      if (mine !== generation) return;
      s.count = answer.parts;
      deps.changed();
    } catch (error) {
      if (error instanceof StaleExtension) goStale();
      // No count: the list, once read, says how many parts there are.
    }
  }

  function goStale(): void {
    if (stale) return;
    stale = true;
    refresher.stop();
    dropped.abort();
    deps.lost();
  }

  function forget(): void {
    generation++;
    dropped.abort();
    dropped = new AbortController();
    s.count = null;
    s.list = null;
    s.view = "part";
    s.importing = false;
    s.limitReached = false;
    s.importError = null;
    s.problem = null;
    s.before = new Set();
    countAsked = false;
    listedOnce = false;
    failures = 0;
  }

  async function importAll(): Promise<void> {
    const page = partsPage(deps.page());
    if (stale || !page || s.importing) return;
    const mine = generation;
    const known = s.list;
    s.importing = true;
    s.importError = null;
    s.view = "parts";
    deps.changed();
    try {
      const answer = await deps.call({ type: "bilibili_parts_import", pageUrl: page.pageUrl });
      if (mine !== generation) return;
      if (answer.ok) {
        s.before = heldBefore(known, answer.value);
        s.list = answer.value;
        s.limitReached = answer.value.limitReached;
        s.problem = null;
        listedOnce = true;
      } else {
        s.importError = answer.message;
      }
    } catch (error) {
      if (error instanceof StaleExtension) {
        goStale();
        return;
      }
      if (mine === generation) s.importError = NO_ANSWER;
    } finally {
      if (mine === generation && !stale) {
        writes++;
        s.importing = false;
        deps.changed();
        refresher.restart();
      }
    }
  }

  /** What the panel needs as it shows the page: the count (once a video), the list (now). */
  function look(): void {
    const page = partsPage(deps.page());
    if (stale || !page || !deps.shown()) return;
    void readCount(page);
    refresher.restart();
  }

  return {
    state: s as Readonly<PartsState>,

    /** The panel was opened or shut: an opening reads the count (once) and the list (once). */
    setOpen(open: boolean): void {
      if (stale) return;
      if (open) look();
      else listedOnce = false;
    },

    /** 「转录全部 N 节」, and 「接着交」 after the queue was full. */
    importAll: () => void importAll(),

    /** 「查看选集」: the list, read again now. */
    showParts(): void {
      if (stale || key === null) return;
      s.view = "parts";
      deps.changed();
      refresher.restart();
    },

    /** 「返回这一节」. */
    showPart(): void {
      s.view = "part";
      s.problem = null;
      deps.changed();
    },

    /** The page's address may have changed: another video starts over; another part does not. */
    navigated(): void {
      if (stale) return;
      const next = videoKey(partsPage(deps.page()));
      if (next === key) return;
      key = next;
      forget();
      deps.changed();
      look();
    },

    /** The account or server changed: what was read belonged to the previous one. */
    reset(): void {
      if (stale) return;
      forget();
      deps.changed();
      look();
    },

    /** The page came back into view. */
    wake(): void {
      refresher.soon();
    },

    destroy(): void {
      stale = true;
      refresher.stop();
      dropped.abort();
    },
  };
}

export type Parts = ReturnType<typeof createParts>;
