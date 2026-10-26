import { describe, expect, test } from "bun:test";
import type { BilibiliParts, BilibiliPartsImport, VideoSummary } from "@verbatim/contract";
import { recognizePage } from "../capture/pages";
import { partStateLabel, partsHeadline } from "../lib/labels";
import type { BackgroundRequest, BackgroundResponse } from "../lib/messages";
import { BUSY_MS, type Clock, IDLE_MS, MIN_GAP_MS } from "../lib/refresh";
import type { Call } from "./link";
import { createParts } from "./parts";

const VIDEO = "https://www.bilibili.com/video/BV1ab411c7de";

type Transcript = VideoSummary["transcript"];

const video = (p: number, transcript: Transcript): VideoSummary => ({
  id: `v${p}`,
  title: `第 ${p} 讲 #线代`,
  platform: "bilibili",
  sourceUrl: `${VIDEO}?p=${p}`,
  durationMs: 600_000,
  createdAt: "2026-10-01T08:00:00.000Z",
  transcript,
  notes: { state: "waiting" },
  coverUrl: null,
});

/** Parts by state: null for a part not in the library. */
const listOf = (...states: (Transcript | null)[]): BilibiliParts => ({
  title: "线性代数",
  tag: "线代",
  parts: states.map((state, i) => ({
    p: i + 1,
    title: `第 ${i + 1} 讲 #线代`,
    durationMs: 600_000,
    pageUrl: i === 0 ? VIDEO : `${VIDEO}?p=${i + 1}`,
    video: state === null ? null : video(i + 1, state),
  })),
});

const READY: Transcript = { state: "ready" };
const QUEUED: Transcript = { state: "queued", position: null };
const FAILED: Transcript = {
  state: "failed",
  error: { code: "download_failed", detail: null },
};

function manualClock() {
  let time = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let next = 1;
  const clock: Clock = {
    now: () => time,
    setTimeout: (run, ms) => {
      timers.set(next, { at: time + ms, run });
      return next++;
    },
    clearTimeout: (handle) => void timers.delete(handle as number),
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const advance = async (ms: number) => {
    time += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= time) {
        timers.delete(id);
        timer.run();
      }
    }
    await flush();
  };
  return { clock, advance, flush };
}

type Sent = { message: BackgroundRequest; open: boolean; resolve: (value: unknown) => void };

function partsOn(address = `${VIDEO}?p=2`) {
  const { clock, advance, flush } = manualClock();
  const sent: Sent[] = [];
  let url = address;
  let shown = true;
  const call = ((message) =>
    new Promise<unknown>((resolve) => {
      sent.push({ message, open: true, resolve });
    })) as Call;
  const parts = createParts({
    call,
    clock,
    page: () => recognizePage(url),
    shown: () => shown,
    changed: () => undefined,
    lost: () => undefined,
  });
  const waiting = (type: BackgroundRequest["type"]) =>
    sent.filter((request) => request.open && request.message.type === type);
  return {
    parts,
    s: parts.state,
    waiting,
    advance,
    async answer<T extends BackgroundRequest["type"]>(type: T, value: BackgroundResponse[T]) {
      const [request] = waiting(type);
      if (!request) throw new Error(`no ${type} request is waiting`);
      request.open = false;
      request.resolve(value);
      await flush();
    },
    goTo(next: string) {
      url = next;
    },
    hide(next = true) {
      shown = !next;
    },
  };
}

const imported = (list: BilibiliParts, over: Partial<BilibiliPartsImport> = {}) => ({
  ok: true as const,
  value: { ...list, queued: 0, existing: 0, limitReached: false, ...over },
});

describe("a Bilibili video in parts", () => {
  test("each opening reads the page's count and the list once; beside the part it polls no more", async () => {
    const t = partsOn();
    t.parts.setOpen(true);
    expect(t.waiting("bilibili_part_count")).toHaveLength(1);
    await t.answer("bilibili_part_count", { parts: 3 });
    expect(t.s.count).toBe(3);
    await t.answer("bilibili_parts", { ok: true, value: listOf(QUEUED, null, null) });
    await t.advance(IDLE_MS * 2);
    t.parts.wake();
    await t.advance(MIN_GAP_MS);
    expect(t.waiting("bilibili_parts")).toHaveLength(0);
    // Opened again: the list is read again for the row, the count is not.
    t.parts.setOpen(false);
    t.parts.setOpen(true);
    expect(t.waiting("bilibili_parts")).toHaveLength(1);
    expect(t.waiting("bilibili_part_count")).toHaveLength(0);
  });

  test("the 选集 view polls every 3 seconds while a part is under way, then every 30; never hidden", async () => {
    const t = partsOn();
    t.parts.setOpen(true);
    await t.answer("bilibili_part_count", { parts: 2 });
    await t.answer("bilibili_parts", { ok: true, value: listOf(READY, READY) });
    t.parts.showParts();
    await t.answer("bilibili_parts", { ok: true, value: listOf(READY, QUEUED) });
    await t.advance(BUSY_MS - 1);
    expect(t.waiting("bilibili_parts")).toHaveLength(0);
    await t.advance(1);
    await t.answer("bilibili_parts", { ok: true, value: listOf(READY, READY) });
    await t.advance(BUSY_MS);
    expect(t.waiting("bilibili_parts")).toHaveLength(0);
    t.hide();
    await t.advance(IDLE_MS);
    // A hidden page asks nothing, and is brought up to date when it is back.
    expect(t.waiting("bilibili_parts")).toHaveLength(0);
    t.hide(false);
    t.parts.wake();
    await t.advance(MIN_GAP_MS);
    expect(t.waiting("bilibili_parts")).toHaveLength(1);
  });

  test("「原来就有」 is what was in the library before the hand-over; a failed part queued again is not", async () => {
    const t = partsOn();
    t.parts.setOpen(true);
    await t.answer("bilibili_part_count", { parts: 3 });
    await t.answer("bilibili_parts", { ok: true, value: listOf(READY, FAILED, null, QUEUED) });
    t.parts.importAll();
    expect(t.s.view).toBe("parts");
    await t.answer("bilibili_parts_import", imported(listOf(READY, QUEUED, QUEUED, QUEUED)));
    // Under way before the hand-over: there before, whatever it says now.
    expect(t.s.before.has(4)).toBe(true);
    expect(partStateLabel(t.s.list?.parts[0]?.video ?? null, t.s.before.has(1)).text).toBe(
      "原来就有",
    );
    expect(t.s.before.has(2)).toBe(false);
    expect(t.s.before.has(3)).toBe(false);
    // Done since: 「完成」, not 「原来就有」.
    expect(partStateLabel(video(3, READY), t.s.before.has(3)).text).toBe("完成");
  });

  test("a list asked for before the hand-over ended is dropped, not drawn over its answer", async () => {
    const t = partsOn();
    t.parts.setOpen(true);
    await t.answer("bilibili_part_count", { parts: 2 });
    t.parts.importAll();
    await t.answer("bilibili_parts_import", imported(listOf(READY, QUEUED)));
    await t.answer("bilibili_parts", { ok: true, value: listOf(null, null) });
    expect(t.s.list?.parts.every((part) => part.video !== null)).toBe(true);
    // No list read before it: a part already done in the answer was there before.
    expect(t.s.before.has(1)).toBe(true);
    expect(t.s.before.has(2)).toBe(false);
  });

  test("the queue filling up says so, and asking again goes on", async () => {
    const t = partsOn();
    t.parts.setOpen(true);
    t.parts.importAll();
    await t.answer("bilibili_parts_import", imported(listOf(QUEUED, null), { limitReached: true }));
    expect(t.s.limitReached).toBe(true);
    t.parts.importAll();
    expect(t.waiting("bilibili_parts_import")).toHaveLength(1);
    await t.answer("bilibili_parts_import", imported(listOf(QUEUED, QUEUED)));
    expect(t.s.limitReached).toBe(false);
  });

  test("another part of the same video keeps what was read; another video starts over", async () => {
    const t = partsOn();
    t.parts.setOpen(true);
    await t.answer("bilibili_part_count", { parts: 2 });
    await t.answer("bilibili_parts", { ok: true, value: listOf(READY, READY) });
    t.parts.showParts();
    t.goTo(VIDEO);
    t.parts.navigated();
    expect(t.s.view).toBe("parts");
    expect(t.s.count).toBe(2);
    t.goTo("https://www.bilibili.com/video/BV1xy411c7zz");
    t.parts.navigated();
    expect(t.s.view).toBe("part");
    expect(t.s.count).toBeNull();
    expect(t.s.list).toBeNull();
    // The panel is open on it: the new video is asked about at once.
    expect(t.waiting("bilibili_part_count").map((r) => r.message)).toContainEqual({
      type: "bilibili_part_count",
      pageUrl: "https://www.bilibili.com/video/BV1xy411c7zz",
    });
  });

  test("a bangumi episode has no parts to ask about", () => {
    const t = partsOn("https://www.bilibili.com/bangumi/play/ep733316");
    t.parts.setOpen(true);
    expect(t.waiting("bilibili_part_count")).toHaveLength(0);
    expect(t.waiting("bilibili_parts")).toHaveLength(0);
  });
});

describe("the 选集 headline", () => {
  test("estimates only what is still to be transcribed, and only when every length is known", () => {
    const parts = listOf(READY, { state: "transcribing", progress: 50 }, QUEUED).parts;
    // 5 + 10 minutes left, at 15 times the speed they play: 1 minute.
    expect(partsHeadline(parts)).toBe("共 3 节 · 约 1 分钟转完");
    const long = parts.map((part) => ({ ...part, durationMs: 9_000_000 }));
    // 75 + 150 minutes left: 15 minutes.
    expect(partsHeadline(long)).toBe("共 3 节 · 约 15 分钟转完");
    expect(partsHeadline(parts.map((part) => ({ ...part, durationMs: null })))).toBe("共 3 节");
    expect(partsHeadline(listOf(READY, READY).parts)).toBe("共 2 节 · 都转完了");
    expect(partsHeadline(listOf(READY, FAILED).parts)).toBe("共 2 节");
  });
});
