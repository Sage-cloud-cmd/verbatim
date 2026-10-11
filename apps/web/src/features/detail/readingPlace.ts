// Keeping the reader's place when the transcript's paragraphs are replaced under them (speakers
// arriving, a new transcription): the paragraph at the top of what they see stays where it is.
// The transcript scrolls in its own box on wide screens and with the page on narrow ones.

/** The paragraph at the top of the visible transcript, and how far its top is from that edge. */
export type ReadingPlace = { index: number; offset: number };

/** The transcript's own scroll box when it has one (wide screens); null when the page scrolls. */
function scrollBox(list: HTMLElement): HTMLElement | null {
  const box = list.closest<HTMLElement>(".transcript-body");
  if (!box || getComputedStyle(box).overflowY === "visible") return null;
  return box;
}

/** Where the visible transcript starts: the box's top, or under the page's sticky switch. */
function topEdge(list: HTMLElement): number {
  const box = scrollBox(list);
  if (box) return box.getBoundingClientRect().top;
  return document.querySelector(".detail-switch")?.getBoundingClientRect().bottom ?? 0;
}

const paragraphsOf = (list: HTMLElement) => list.querySelectorAll<HTMLElement>("[data-index]");

/** Null when nothing has been scrolled past (or the transcript is not on screen): nothing to keep. */
export function readPlace(list: HTMLElement | null): ReadingPlace | null {
  if (!list || list.getClientRects().length === 0) return null;
  const edge = topEdge(list);
  for (const [index, el] of paragraphsOf(list).entries()) {
    const rect = el.getBoundingClientRect();
    if (rect.bottom <= edge) continue;
    return index === 0 && rect.top >= edge ? null : { index, offset: rect.top - edge };
  }
  return null;
}

/** Scrolls so that paragraph `index` sits `offset` from the top edge, as the one read before did. */
export function restorePlace(list: HTMLElement | null, index: number, offset: number): void {
  const el = list ? paragraphsOf(list)[index] : undefined;
  if (!list || !el) return;
  const delta = el.getBoundingClientRect().top - topEdge(list) - offset;
  const box = scrollBox(list);
  if (box) box.scrollTop += delta;
  else window.scrollBy(0, delta);
}
