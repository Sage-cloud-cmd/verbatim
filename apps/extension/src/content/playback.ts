import { paragraphAt } from "@verbatim/core";

// The page's own video: which one timestamps seek, and where the transcript follows playback.

export type VideoCandidate = {
  /** Playing right now (not paused, not ended). */
  playing: boolean;
  /** Pixels of it inside the viewport. */
  visibleArea: number;
  /** Its whole on-page size, visible or not. */
  area: number;
};

/**
 * Which of a page's videos is "the" video: a playing one first, else the largest on screen, else
 * the largest at all (scrolled away). A feed (Douyin) keeps several `<video>` elements around —
 * preloaded and paused, or off screen — so the first in the document is often the wrong one.
 * -1 when there are none.
 */
export function pickVideo(candidates: readonly VideoCandidate[]): number {
  const rank = (c: VideoCandidate) => [c.playing ? 1 : 0, c.visibleArea, c.area];
  const beats = (a: number[], b: number[]) => {
    const at = a.findIndex((value, i) => value !== b[i]);
    return at >= 0 && (a[at] as number) > (b[at] as number);
  };
  let best = -1;
  candidates.forEach((candidate, index) => {
    const leader = candidates[best];
    if (!leader || beats(rank(candidate), rank(leader))) best = index;
  });
  return best;
}

export function pageVideo(doc: Document = document): HTMLVideoElement | null {
  const videos = [...doc.querySelectorAll("video")];
  const width = window.innerWidth;
  const height = window.innerHeight;
  const index = pickVideo(
    videos.map((video) => {
      const box = video.getBoundingClientRect();
      const across = Math.max(0, Math.min(box.right, width) - Math.max(box.left, 0));
      const down = Math.max(0, Math.min(box.bottom, height) - Math.max(box.top, 0));
      return {
        playing: !video.paused && !video.ended,
        visibleArea: across * down,
        area: box.width * box.height,
      };
    }),
  );
  return videos[index] ?? null;
}

/**
 * Whether any of the page's videos has played some of itself. A 小鹅通 lesson's audio address is
 * loaded once its player starts: a page whose video never played may simply not have it yet.
 */
export function videoHasPlayed(doc: Pick<Document, "querySelectorAll"> = document): boolean {
  return [...doc.querySelectorAll("video")].some(
    (video) => video.played.length > 0 || video.currentTime > 0,
  );
}

/** Jumps the page's video to `ms` and plays it. False when the page shows no video. */
export function seekPage(ms: number): boolean {
  const video = pageVideo();
  if (!video) return false;
  video.currentTime = ms / 1000;
  void video.play().catch(() => undefined);
  return true;
}

/** Pauses the page's video, or plays it: what space does on every supported site. */
export function togglePlayback(): boolean {
  const video = pageVideo();
  if (!video) return false;
  if (video.paused || video.ended) void video.play().catch(() => undefined);
  else video.pause();
  return true;
}

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/**
 * Highlights the transcript paragraph playing in the page's video and keeps it in view. Once the
 * person scrolls the transcript themselves, following pauses until `resume()` (the "back to the
 * current spot" button, or a timestamp click).
 */
export function createFollow(options: {
  scroller: HTMLElement;
  /** Start times of the paragraphs on screen, in order. */
  starts: () => readonly { startMs: number }[];
  row: (index: number) => HTMLElement | null;
  /** Whether the transcript is on screen at all (panel open, its tab chosen, page visible). */
  shown: () => boolean;
  /** Show or hide the "back to the current spot" button. */
  offTrack: (off: boolean) => void;
}) {
  const { scroller } = options;
  let following = true;
  let active = -1;
  let timer: ReturnType<typeof setInterval> | undefined;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  function reveal(index: number, smooth: boolean): void {
    const row = options.row(index);
    if (!row) return;
    const top = row.offsetTop;
    const inView =
      top >= scroller.scrollTop + 8 &&
      top + Math.min(row.offsetHeight, scroller.clientHeight / 2) <=
        scroller.scrollTop + scroller.clientHeight - 8;
    if (inView) return;
    scroller.scrollTo({
      top: Math.max(0, top - scroller.clientHeight * 0.3),
      behavior: smooth && !reducedMotion.matches ? "smooth" : "auto",
    });
  }

  function mark(index: number, on: boolean): void {
    const row = options.row(index);
    if (!row) return;
    if (on) row.dataset.active = "true";
    else delete row.dataset.active;
  }

  function tick(): void {
    if (!options.shown()) return;
    const video = pageVideo();
    const index = video ? paragraphAt(options.starts(), video.currentTime * 1000) : -1;
    if (index !== active) {
      mark(active, false);
      mark(index, true);
      active = index;
      if (following && index >= 0) reveal(index, true);
    }
    options.offTrack(!following && active >= 0);
  }

  function pause(): void {
    if (!following) return;
    following = false;
    options.offTrack(active >= 0);
  }

  const onWheel = (event: Event) => {
    if (event.isTrusted) pause();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.isTrusted && SCROLL_KEYS.has(event.key)) pause();
  };
  scroller.addEventListener("wheel", onWheel, { passive: true });
  scroller.addEventListener("touchmove", onWheel, { passive: true });
  scroller.addEventListener("keydown", onKey);

  return {
    start(): void {
      if (timer === undefined) timer = setInterval(tick, 500);
      tick();
    },
    stop(): void {
      clearInterval(timer);
      timer = undefined;
    },
    /** Follow playback again and bring the current paragraph into view. */
    resume(): void {
      following = true;
      options.offTrack(false);
      if (active >= 0) reveal(active, true);
      tick();
    },
    /** The paragraphs were drawn again: mark the playing one afresh. */
    redrawn(): void {
      active = -1;
      tick();
    },
    /** The transcript came back on screen: put the playing paragraph in view without animating. */
    shownAgain(): void {
      tick();
      if (following && active >= 0) reveal(active, false);
    },
  };
}
