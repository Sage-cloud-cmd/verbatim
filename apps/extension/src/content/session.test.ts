import { describe, expect, test } from "bun:test";
import type { Notes, Segment, TextSoFar, VideoDetail, VideoSummary } from "@verbatim/contract";
import { recognizePage } from "../capture/pages";
import { NO_ANSWER } from "../lib/labels";
import type { BackgroundRequest, BackgroundResponse, TabState } from "../lib/messages";
import { BUSY_MS, type Clock, IDLE_MS, SO_FAR_MS } from "../lib/refresh";
import { type Call, NoAnswer, StaleExtension } from "./link";
import { createSession } from "./session";

const PAGE_A = "https://www.bilibili.com/video/BV1ab411c7de";
const PAGE_B = "https://www.bilibili.com/video/BV1xy411c7zz";

const summary = (over: Partial<VideoSummary> = {}): VideoSummary => ({
  id: "a",
  title: "视频 A",
  platform: "bilibili",
  sourceUrl: PAGE_A,
  durationMs: 60_000,
  createdAt: "2026-10-01T08:00:00.000Z",
  transcriptRevision: 2,
  transcript: { state: "ready" },
  notes: { state: "ready", edited: false, stale: false },
  coverUrl: null,
  ...over,
});

const detail = (over: Partial<VideoDetail> = {}): VideoDetail => ({
  ...summary(),
  language: "zh",
  transcriptInfo: { origin: "asr", engine: null, segmentCount: 1, revision: 2 },
  media: { available: false, expiresAt: null },
  transcribeAgain: true,
  notesDraft: null,
  notesThinking: null,
  ...over,
});

const segments = (text: string): Segment[] => [{ index: 0, startMs: 0, endMs: 2_000, text }];

const notes = (markdown: string): Notes => ({
  markdown,
  revision: 1,
  edited: false,
  model: "m",
  stale: false,
  updatedAt: "2026-10-01T08:00:00.000Z",
});

/** Timers that only run when the test says so. */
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

type Sent = {
  message: BackgroundRequest;
  signal: AbortSignal | undefined;
  open: boolean;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

/** A session on `address` whose requests to the background wait until the test answers them. */
function page(address = PAGE_A) {
  const { clock, advance, flush } = manualClock();
  const sent: Sent[] = [];
  let url = address;
  let shown = true;
  const call = ((message, options) =>
    new Promise<unknown>((resolve, reject) => {
      sent.push({ message, signal: options?.signal, open: true, resolve, reject });
    })) as Call;
  const session = createSession({
    call,
    clock,
    page: () => recognizePage(url),
    visible: () => shown,
    changed: () => undefined,
  });
  const waiting = (type: BackgroundRequest["type"]) =>
    sent.filter((request) => request.open && request.message.type === type);
  const take = (type: BackgroundRequest["type"]): Sent => {
    const [request] = waiting(type);
    if (!request) throw new Error(`no ${type} request is waiting`);
    request.open = false;
    return request;
  };
  const lookup = (over: Partial<TabState> = {}): TabState => ({
    serverOrigin: "https://verbatim.example.com",
    paired: true,
    page: recognizePage(url),
    unsupported: null,
    importing: null,
    video: null,
    problem: null,
    problemCode: null,
    problemTransient: null,
    newVersion: null,
    ...over,
  });
  return {
    session,
    s: session.state,
    sent,
    waiting,
    advance,
    lookup,
    /** Answers the oldest waiting request of this type. */
    async answer<T extends BackgroundRequest["type"]>(type: T, value: BackgroundResponse[T]) {
      take(type).resolve(value);
      await flush();
    },
    async fail(type: BackgroundRequest["type"], error: Error) {
      take(type).reject(error);
      await flush();
    },
    goTo(next: string) {
      url = next;
    },
    /** The page goes out of view, or comes back. */
    show(visible: boolean) {
      shown = visible;
    },
    /** The page with its launcher up and the lookup answered. */
    async started(state: Partial<TabState> = {}) {
      session.start();
      await this.answer("prefs_get", { launcher: true, panelPosition: null });
      await this.answer("page_state", lookup(state));
    },
  };
}

describe("opening the panel", () => {
  test("draws what the lookup already knows, and asks for record, transcript and notes at once", async () => {
    const p = page();
    await p.started({ video: summary() });
    p.session.setOpen(true);
    // On screen before any answer: the title and the state, from the launcher's lookup.
    expect(p.s.video?.title).toBe("视频 A");
    expect(p.s.video?.notes.state).toBe("ready");
    // All three are on their way together; the transcript names the revision the lookup gave.
    expect(p.waiting("panel_video")).toHaveLength(1);
    expect(p.waiting("panel_notes")).toHaveLength(1);
    expect(p.waiting("panel_transcript").map((request) => request.message)).toEqual([
      { type: "panel_transcript", videoId: "a", revision: 2 },
    ]);
    // Each is shown when it arrives, whatever the others are doing.
    await p.answer("panel_notes", { ok: true, value: notes("# 笔记") });
    expect(p.s.notes?.markdown).toBe("# 笔记");
    expect(p.s.paragraphs).toBeNull();
    await p.answer("panel_transcript", {
      ok: true,
      value: { segments: segments("你好"), revision: 2 },
    });
    expect(p.s.paragraphs?.map((paragraph) => paragraph.text)).toEqual(["你好"]);
    expect(p.waiting("panel_video")).toHaveLength(1);
    // The record agrees with what was read: nothing is asked for twice.
    await p.answer("panel_video", { ok: true, value: detail() });
    expect(p.waiting("panel_transcript")).toHaveLength(0);
    expect(p.waiting("panel_notes")).toHaveLength(0);
  });

  test("opened while a lookup is still out, the reads do not queue behind it", async () => {
    const p = page();
    await p.started({ video: summary() });
    await p.advance(IDLE_MS);
    expect(p.waiting("page_state")).toHaveLength(1);
    p.session.setOpen(true);
    expect(p.waiting("panel_transcript")).toHaveLength(1);
    expect(p.waiting("panel_notes")).toHaveLength(1);
  });

  test("a transcript that turns out newer than the record said is not read a second time", async () => {
    const p = page();
    await p.started({ video: summary() });
    p.session.setOpen(true);
    // Asked for revision 2; the transcript had moved on, and what is there now is revision 3.
    await p.answer("panel_transcript", {
      ok: true,
      value: { segments: segments("新"), revision: 3 },
    });
    expect(p.s.shownRevision).toBe(3);
    expect(p.waiting("panel_transcript")).toHaveLength(0);
  });

  test("a transcript that has moved on from the revision asked for: the video is read again, then the new revision", async () => {
    const p = page();
    await p.started({ video: summary() });
    p.session.setOpen(true);
    await p.answer("panel_notes", { ok: true, value: notes("# 笔记") });
    await p.answer("panel_video", { ok: true, value: detail() });
    // The server: revision 2 is no longer the transcript's (409).
    await p.answer("panel_transcript", { ok: false, message: "x", code: "conflict" });
    // Not an error to show, and not the same stale revision asked for again.
    expect(p.s.transcriptProblem).toBeNull();
    expect(p.waiting("panel_transcript")).toHaveLength(0);
    // The record is read again at once, not at the next idle poll.
    expect(p.waiting("panel_video")).toHaveLength(1);
    const info = { origin: "asr" as const, engine: null, segmentCount: 1, revision: 3 };
    await p.answer("panel_video", {
      ok: true,
      value: detail({ transcriptRevision: 3, transcriptInfo: info }),
    });
    // …and the revision it names is asked for straight away.
    expect(p.waiting("panel_transcript").map((request) => request.message)).toEqual([
      { type: "panel_transcript", videoId: "a", revision: 3 },
    ]);
    await p.answer("panel_transcript", {
      ok: true,
      value: { segments: segments("新"), revision: 3 },
    });
    expect(p.s.paragraphs?.map((paragraph) => paragraph.text)).toEqual(["新"]);
  });

  test("a record that still names the revision the server refused is not asked for in a tight loop", async () => {
    const p = page();
    await p.started({ video: summary() });
    p.session.setOpen(true);
    await p.answer("panel_notes", { ok: true, value: notes("# 笔记") });
    await p.answer("panel_video", { ok: true, value: detail() });
    await p.answer("panel_transcript", { ok: false, message: "x", code: "conflict" });
    await p.answer("panel_video", { ok: true, value: detail() });
    expect(p.waiting("panel_transcript")).toHaveLength(0);
    // Tried again a few seconds later all the same: it must not stay unread for good.
    await p.advance(BUSY_MS);
    expect(p.waiting("panel_transcript")).toHaveLength(1);
  });

  test("a server that names no revision in its lookup is read once the record says which", async () => {
    const p = page();
    const { transcriptRevision: _, ...old } = summary();
    await p.started({ video: old });
    p.session.setOpen(true);
    expect(p.waiting("panel_transcript")).toHaveLength(0);
    await p.answer("panel_video", { ok: true, value: detail() });
    expect(p.waiting("panel_transcript").map((request) => request.message)).toEqual([
      { type: "panel_transcript", videoId: "a", revision: 2 },
    ]);
  });

  test("a new revision is read when the record reports it; the one on screen is not read again", async () => {
    const p = page();
    await p.started({ video: summary() });
    p.session.setOpen(true);
    await p.answer("panel_notes", { ok: true, value: notes("# 笔记") });
    await p.answer("panel_transcript", {
      ok: true,
      value: { segments: segments("旧"), revision: 2 },
    });
    await p.answer("panel_video", { ok: true, value: detail() });
    await p.advance(IDLE_MS);
    // Speakers arrived: the same video at revision 3.
    const info = { origin: "asr" as const, engine: null, segmentCount: 1, revision: 3 };
    await p.answer("panel_video", {
      ok: true,
      value: detail({ transcriptRevision: 3, transcriptInfo: info }),
    });
    expect(p.waiting("panel_transcript").map((request) => request.message)).toEqual([
      { type: "panel_transcript", videoId: "a", revision: 3 },
    ]);
    await p.answer("panel_transcript", {
      ok: true,
      value: { segments: segments("新"), revision: 3 },
    });
    expect(p.s.paragraphs?.map((paragraph) => paragraph.text)).toEqual(["新"]);
    expect(p.waiting("panel_transcript")).toHaveLength(0);
  });

  test("while speakers are still to come, the video is watched at the busy rhythm", async () => {
    const p = page();
    await p.started({ video: summary({ notes: { state: "none" } }) });
    p.session.setOpen(true);
    const pending = { origin: "asr" as const, engine: null, segmentCount: 1, revision: 2 };
    await p.answer("panel_video", {
      ok: true,
      value: detail({
        notes: { state: "none" },
        transcriptInfo: { ...pending, speakersPending: true },
      }),
    });
    await p.advance(BUSY_MS);
    expect(p.waiting("panel_video")).toHaveLength(1);
    // Settled: back to the idle rhythm.
    await p.answer("panel_video", {
      ok: true,
      value: detail({ notes: { state: "none" }, transcriptInfo: pending }),
    });
    await p.advance(BUSY_MS);
    expect(p.waiting("panel_video")).toHaveLength(0);
  });

  test("the tab is chosen once per opening and then left to the person", async () => {
    const p = page();
    const waiting = summary({
      transcriptRevision: null,
      transcript: { state: "transcribing", progress: 40 },
      notes: { state: "waiting" },
    });
    await p.started({ video: waiting });
    p.session.setOpen(true);
    expect(p.s.tabChoice).toBe("transcript");
    // The transcript finished and the notes are being written: the reader is not moved.
    const writing = detail({ notes: { state: "generating", progress: 10 }, notesDraft: "# 草稿" });
    await p.answer("panel_video", { ok: true, value: writing });
    expect(p.s.tabChoice).toBe("transcript");
    p.session.pickTab("notes");
    await p.advance(BUSY_MS);
    expect(p.s.tabChoice).toBe("notes");
    // Opened again while the notes are written: this time the notes are the thing to see.
    p.session.pickTab("transcript");
    p.session.setOpen(false);
    p.session.setOpen(true);
    expect(p.s.tabChoice).toBe("notes");
  });
});

describe("the launcher's one click", () => {
  test("on a page that is not in Verbatim, the click hands it over", async () => {
    const p = page();
    await p.started();
    p.session.launch();
    expect(p.s.open).toBe(true);
    expect(p.waiting("page_import")).toHaveLength(1);
    expect(p.s.importing?.stage).toBe("reading");
  });

  test("clicked before the lookup answers, it waits for the answer — and imports only a new page", async () => {
    const fresh = page();
    fresh.session.start();
    fresh.session.launch();
    expect(fresh.waiting("page_import")).toHaveLength(0);
    await fresh.answer("page_state", fresh.lookup());
    expect(fresh.waiting("page_import")).toHaveLength(1);

    const known = page();
    known.session.start();
    known.session.launch();
    await known.answer("page_state", known.lookup({ video: summary() }));
    expect(known.waiting("page_import")).toHaveLength(0);
    expect(known.s.video?.id).toBe("a");
    // The lookup that was out carries on into reading the video: one round, not two.
    await known.answer("panel_notes", { ok: true, value: notes("# 笔记") });
    await known.answer("panel_transcript", {
      ok: true,
      value: { segments: segments("你好"), revision: 2 },
    });
    await known.answer("panel_video", { ok: true, value: detail() });
    expect(known.waiting("panel_video")).toHaveLength(0);
    expect(known.waiting("panel_notes")).toHaveLength(0);

    const unpaired = page();
    unpaired.session.start();
    unpaired.session.launch();
    await unpaired.answer("page_state", unpaired.lookup({ paired: false }));
    expect(unpaired.waiting("page_import")).toHaveLength(0);
  });

  test("opening the panel from the toolbar hands nothing over by itself", async () => {
    const p = page();
    await p.started();
    p.session.setOpen(true);
    await p.answer("page_state", p.lookup());
    await p.advance(BUSY_MS);
    expect(p.waiting("page_import")).toHaveLength(0);
    expect(p.s.busy).toBeNull();
  });

  test("a captions import shows the text it has just sent, without reading it back", async () => {
    const p = page();
    await p.started();
    p.session.launch();
    const video = summary({ transcriptRevision: 1, notes: { state: "queued" } });
    await p.answer("page_import", {
      ok: true,
      value: { video, reused: false, sent: "subtitles", segments: segments("刚读到的字幕") },
    });
    expect(p.s.paragraphs?.map((paragraph) => paragraph.text)).toEqual(["刚读到的字幕"]);
    expect(p.s.shownRevision).toBe(1);
    expect(p.waiting("panel_transcript")).toHaveLength(0);
    // The record confirms the same revision: still nothing to read.
    const info = {
      origin: "platform_subtitles" as const,
      engine: null,
      segmentCount: 1,
      revision: 1,
    };
    await p.answer("panel_video", {
      ok: true,
      value: detail({ ...video, transcriptInfo: info }),
    });
    expect(p.waiting("panel_transcript")).toHaveLength(0);
  });

  test("while the import waits on the server, a video that shows up in the lookup is shown", async () => {
    // A server that answers the import at once but whose answer is lost on the way back.
    const p = page();
    await p.started();
    p.session.setOpen(true);
    await p.answer("page_state", p.lookup());
    p.session.importPage();
    // The page keeps being looked up at the busy rhythm for as long as the import is out.
    for (let round = 0; round < 2; round++) {
      await p.advance(BUSY_MS);
      expect(p.waiting("page_state")).toHaveLength(1);
      if (round === 0) await p.answer("page_state", p.lookup());
    }
    const fetching = summary({
      transcriptRevision: null,
      transcript: { state: "fetching" },
      notes: { state: "waiting" },
    });
    await p.answer("page_state", p.lookup({ video: fetching }));
    expect(p.s.video?.transcript.state).toBe("fetching");
    // The import's own late failure does not take the video away again.
    await p.answer("page_import", { ok: false, message: "连接慢", transient: "slow" });
    expect(p.s.video?.id).toBe("a");
    expect(p.s.actionError).toBeNull();
  });

  test("an instant answer to an audio import is a video being fetched, and its failure comes later", async () => {
    // 小鹅通: the server answers before it has tried the address; the download then fails.
    const p = page("https://appabc123xyz.h5.xet.pomoho.com/p/course/video/v_64f0a1b2c3d4e5");
    await p.started();
    p.session.launch();
    const fetching = summary({
      platform: "xiaoe",
      transcriptRevision: null,
      transcript: { state: "fetching" },
      notes: { state: "waiting" },
    });
    await p.answer("page_import", {
      ok: true,
      value: { video: fetching, reused: false, sent: "media" },
    });
    expect(p.s.video?.transcript.state).toBe("fetching");
    const failure = (code: "source_unavailable" | "download_failed") =>
      detail({
        ...fetching,
        transcriptInfo: null,
        transcribeAgain: false,
        transcript: { state: "failed", error: { code, detail: null } },
      });
    await p.answer("panel_video", { ok: true, value: failure("source_unavailable") });
    // No audio on the server and nothing the server can fetch by itself: nothing is retried
    // behind the person's back.
    expect(p.waiting("video_action")).toHaveLength(0);
    // 「重新交给 Verbatim」: the address that expired must not go a second time…
    p.session.importPage();
    expect(p.waiting("page_import").map((request) => request.message)).toEqual([
      { type: "page_import", fresh: true },
    ]);
    await p.answer("page_import", {
      ok: true,
      value: { video: fetching, reused: true, sent: "media" },
    });
    await p.answer("panel_video", { ok: true, value: failure("download_failed") });
    // …but after a failure that says nothing about the address (the server restarted), it may.
    p.session.importPage();
    expect(p.waiting("page_import").map((request) => request.message)).toEqual([
      { type: "page_import" },
    ]);
  });

  test("a Douyin address that fails after the instant answer: the server is asked to fetch the video itself, once", async () => {
    const p = page("https://www.douyin.com/video/7400000000000000001");
    await p.started();
    p.session.launch();
    const fetching = summary({
      platform: "douyin",
      transcriptRevision: null,
      transcript: { state: "fetching" },
      notes: { state: "waiting" },
    });
    await p.answer("page_import", {
      ok: true,
      value: { video: fetching, reused: false, sent: "media" },
    });
    const record = (transcript: VideoDetail["transcript"]) =>
      detail({ ...fetching, transcriptInfo: null, transcribeAgain: true, transcript });
    const expired = {
      state: "failed" as const,
      error: { code: "source_unavailable" as const, detail: null },
    };
    // Still fetching: nothing to do yet.
    await p.answer("panel_video", { ok: true, value: record({ state: "fetching" }) });
    expect(p.waiting("video_action")).toHaveLength(0);
    await p.advance(BUSY_MS);
    await p.answer("panel_video", { ok: true, value: record(expired) });
    expect(p.waiting("video_action").map((request) => request.message)).toEqual([
      { type: "video_action", videoId: "a", action: "retry" },
    ]);
    // The server's own fetch fails too (a private video): that is the answer, not a loop.
    await p.answer("video_action", {
      ok: true,
      value: { ...fetching, transcript: { state: "queued", position: 1 } },
    });
    await p.answer("panel_video", { ok: true, value: record(expired) });
    expect(p.waiting("video_action")).toHaveLength(0);
  });

  test("what the server was handed as a link, or cannot fetch again, is not retried behind the person's back", async () => {
    for (const [sent, code] of [
      ["link", "source_unavailable"],
      ["media", "media_too_long"],
    ] as const) {
      const p = page("https://www.douyin.com/video/7400000000000000001");
      await p.started();
      p.session.launch();
      const fetching = summary({
        platform: "douyin",
        transcriptRevision: null,
        transcript: { state: "fetching" },
      });
      await p.answer("page_import", { ok: true, value: { video: fetching, reused: false, sent } });
      await p.answer("panel_video", {
        ok: true,
        value: detail({
          ...fetching,
          transcriptInfo: null,
          transcript: { state: "failed", error: { code, detail: null } },
        }),
      });
      expect(p.waiting("video_action")).toHaveLength(0);
    }
  });

  test("a lookup that was on its way when the import ended starts nothing", async () => {
    const p = page();
    await p.started();
    p.session.launch();
    await p.advance(BUSY_MS);
    // Asked while the import was running; answered — still saying so — after it failed.
    expect(p.waiting("page_state")).toHaveLength(1);
    await p.answer("page_import", { ok: false, message: "没有从页面读到音频地址" });
    expect(p.s.actionError?.message).toBe("没有从页面读到音频地址");
    await p.answer("page_state", p.lookup({ importing: { stage: "reading", startedAt: 0 } }));
    expect(p.waiting("page_import")).toHaveLength(0);
    expect(p.waiting("import_join")).toHaveLength(0);
    expect(p.s.busy).toBeNull();
    expect(p.s.actionError?.message).toBe("没有从页面读到音频地址");
  });

  test("an import started before this panel knew of it is joined, never started again", async () => {
    const p = page();
    await p.started({ importing: { stage: "sent", startedAt: 0 } });
    p.session.setOpen(true);
    await p.answer("page_state", p.lookup({ importing: { stage: "sent", startedAt: 0 } }));
    expect(p.s.busy).toBe("import");
    expect(p.waiting("import_join")).toHaveLength(1);
    expect(p.waiting("page_import")).toHaveLength(0);
    // It had already ended by the time the panel asked: nothing to show, nothing to resubmit.
    await p.answer("import_join", null);
    expect(p.s.busy).toBeNull();
    expect(p.waiting("page_import")).toHaveLength(0);
    // The launcher no longer says 「提交中」 on the strength of the lookup from before.
    expect(p.s.tab?.importing).toBeNull();
  });
});

describe("the text recognised so far, while the video is transcribed", () => {
  const transcribing = summary({
    transcriptRevision: null,
    transcript: { state: "transcribing", progress: 30 },
    notes: { state: "waiting" },
  });
  const record = (over: Partial<VideoDetail> = {}) =>
    detail({ ...transcribing, transcriptInfo: null, ...over });
  const line = (index: number, text: string) => ({
    index,
    startMs: index * 60_000,
    endMs: index * 60_000 + 5_000,
    text,
  });
  const soFar = (
    segments: Segment[],
    next: number,
    over: Partial<TextSoFar> = {},
  ): BackgroundResponse["panel_so_far"] => ({
    ok: true,
    value: {
      segments,
      next,
      fromStart: segments[0]?.index === 0,
      coveredMs: (segments.at(-1)?.endMs ?? 0) as number,
      durationMs: 600_000,
      transcriptRevision: null,
      ...over,
    },
  });
  /** Requests out and still wanted: one that was dropped ends there (`link.ts` rejects it). */
  const asked = (p: ReturnType<typeof page>) =>
    p
      .waiting("panel_so_far")
      .filter((request) => !request.signal?.aborted)
      .map((request) => request.message);
  const shownText = (p: ReturnType<typeof page>) =>
    p.s.soFar?.paragraphs.map((paragraph) => paragraph.text).join(" ") ?? null;

  test("is read at once when the panel opens, then every two seconds from where it stands", async () => {
    const p = page();
    await p.started({ video: transcribing });
    p.session.setOpen(true);
    expect(asked(p)).toEqual([{ type: "panel_so_far", videoId: "a", after: 0 }]);
    await p.answer("panel_so_far", soFar([line(0, "第一句"), line(1, "第二句")], 7));
    expect(shownText(p)).toContain("第一句");
    expect(p.s.soFar?.coveredMs).toBe(65_000);
    // Not again in the same breath…
    await p.advance(1_999);
    expect(asked(p)).toEqual([]);
    // …but two seconds after the last one, as on the website, asking only for what is new.
    await p.advance(1);
    expect(asked(p)).toEqual([{ type: "panel_so_far", videoId: "a", after: 7 }]);
    await p.answer("panel_so_far", soFar([line(2, "第三句")], 9));
    expect(shownText(p)).toContain("第一句");
    expect(shownText(p)).toContain("第三句");
  });

  test("stops while the panel is closed or the page hidden, and picks up again when they are back", async () => {
    const p = page();
    await p.started({ video: transcribing });
    p.session.setOpen(true);
    await p.answer("panel_so_far", soFar([line(0, "第一句")], 3));
    await p.answer("panel_video", { ok: true, value: record() });
    p.session.setOpen(false);
    expect(p.s.soFar).toBeNull();
    // The launcher keeps the page looked up meanwhile; the text so far is not read.
    for (let round = 0; round < 3; round++) {
      await p.advance(BUSY_MS);
      while (p.waiting("page_state").length > 0) {
        await p.answer("page_state", p.lookup({ video: transcribing }));
      }
    }
    expect(asked(p)).toEqual([]);
    // Opened again: read from the start, since nothing was kept meanwhile.
    p.session.setOpen(true);
    expect(asked(p)).toEqual([{ type: "panel_so_far", videoId: "a", after: 0 }]);
    await p.answer("panel_so_far", soFar([line(0, "第一句")], 3));
    p.show(false);
    await p.advance(SO_FAR_MS * 5);
    expect(asked(p)).toEqual([]);
    p.show(true);
    p.session.wake();
    expect(asked(p)).toEqual([{ type: "panel_so_far", videoId: "a", after: 3 }]);
  });

  test("is read only while the 原文 tab is showing; the status goes on either way", async () => {
    const p = page();
    await p.started({ video: transcribing });
    p.session.setOpen(true);
    expect(p.s.tabChoice).toBe("transcript");
    await p.answer("panel_so_far", soFar([line(0, "第一句")], 3));
    p.session.pickTab("notes");
    for (let round = 0; round < 3; round++) {
      await p.advance(BUSY_MS);
      expect(p.waiting("panel_video")).toHaveLength(1);
      await p.answer("panel_video", { ok: true, value: record() });
    }
    expect(asked(p)).toEqual([]);
    // Back on 原文: what came meanwhile is asked for at once, from where it stood.
    p.session.pickTab("transcript");
    expect(asked(p)).toEqual([{ type: "panel_so_far", videoId: "a", after: 3 }]);
  });

  test("stays until the transcript itself has been read, which then takes its place", async () => {
    const p = page();
    await p.started({ video: transcribing });
    p.session.setOpen(true);
    await p.answer("panel_so_far", soFar([line(0, "识别中的一句")], 3));
    await p.answer("panel_video", { ok: true, value: record() });
    // The transcript is stored: the record says so, and the transcript is asked for.
    const info = { origin: "asr" as const, engine: null, segmentCount: 1, revision: 1 };
    await p.advance(BUSY_MS);
    await p.answer("panel_video", {
      ok: true,
      value: record({
        transcriptRevision: 1,
        transcript: { state: "ready" },
        transcriptInfo: info,
      }),
    });
    expect(shownText(p)).toBe("识别中的一句");
    expect(p.waiting("panel_transcript")).toHaveLength(1);
    await p.answer("panel_transcript", {
      ok: true,
      value: { segments: segments("完整的转录"), revision: 1 },
    });
    expect(p.s.soFar).toBeNull();
    expect(p.s.paragraphs?.map((paragraph) => paragraph.text)).toEqual(["完整的转录"]);
    await p.advance(SO_FAR_MS * 3);
    expect(asked(p)).toEqual([]);
  });

  test("goes with the attempt: after a failure the next attempt's text starts from nothing", async () => {
    const p = page();
    await p.started({ video: transcribing });
    p.session.setOpen(true);
    await p.answer("panel_so_far", soFar([line(0, "旧的一句")], 3));
    await p.answer("panel_video", {
      ok: true,
      value: record({
        transcript: { state: "failed", error: { code: "asr_failed", detail: null } },
      }),
    });
    expect(p.s.soFar).toBeNull();
    await p.advance(IDLE_MS);
    await p.answer("panel_video", { ok: true, value: record() });
    expect(asked(p)).toEqual([{ type: "panel_so_far", videoId: "a", after: 0 }]);
  });

  test("the backup recognizer starting over replaces what was held", async () => {
    const p = page();
    await p.started({ video: transcribing });
    p.session.setOpen(true);
    await p.answer("panel_so_far", soFar([line(0, "主服务"), line(1, "的两句")], 5));
    await p.advance(SO_FAR_MS);
    await p.answer("panel_so_far", soFar([line(0, "备用服务从头来")], 2, { fromStart: true }));
    expect(shownText(p)).toBe("备用服务从头来");
  });

  test("a video transcribed again keeps its previous transcript on screen and reads no text so far", async () => {
    const p = page();
    const again = summary({ transcript: { state: "transcribing", progress: 10 } });
    await p.started({ video: again });
    p.session.setOpen(true);
    await p.advance(SO_FAR_MS * 2);
    expect(asked(p)).toEqual([]);
    expect(p.waiting("panel_transcript")).toHaveLength(1);
  });
});

describe("connecting from the panel, in another tab", () => {
  test("the panel stays open, and the click on 「转文字」 that met 「还没连接」 is carried on", async () => {
    const p = page();
    p.session.start();
    await p.answer("prefs_get", { launcher: true, panelPosition: null });
    // Clicked before the lookup said the extension is not connected.
    p.session.launch();
    await p.answer("page_state", p.lookup({ paired: false }));
    expect(p.s.open).toBe(true);
    expect(p.waiting("page_import")).toHaveLength(0);
    // 「去连接」: the website pairs the extension, and every page is told the account changed.
    p.session.reset();
    expect(p.s.open).toBe(true);
    while (p.waiting("page_state").length > 0) await p.answer("page_state", p.lookup());
    expect(p.waiting("page_import")).toHaveLength(1);
  });

  test("a token the server had refused: connected again, the hand-over goes ahead too", async () => {
    const p = page();
    p.session.start();
    await p.answer("prefs_get", { launcher: true, panelPosition: null });
    p.session.launch();
    const refused = { problem: "令牌无效", problemCode: "unauthorized" as const };
    await p.answer("page_state", p.lookup(refused));
    expect(p.waiting("page_import")).toHaveLength(0);
    p.session.reset();
    expect(p.s.open).toBe(true);
    while (p.waiting("page_state").length > 0) await p.answer("page_state", p.lookup());
    expect(p.waiting("page_import")).toHaveLength(1);
  });

  test("a hand-over the server refused the token for is made again once connected", async () => {
    const p = page();
    await p.started();
    p.session.launch();
    await p.answer("page_import", { ok: false, message: "令牌无效", code: "unauthorized" });
    const refused = { problem: "令牌无效", problemCode: "unauthorized" as const };
    while (p.waiting("page_state").length > 0) await p.answer("page_state", p.lookup(refused));
    p.session.reset();
    expect(p.s.open).toBe(true);
    while (p.waiting("page_state").length > 0) await p.answer("page_state", p.lookup());
    expect(p.waiting("page_import")).toHaveLength(1);
  });

  test("opened from the toolbar, only opened: connecting keeps it open and hands nothing over", async () => {
    const p = page();
    await p.started({ paired: false });
    p.session.setOpen(true);
    p.session.reset();
    expect(p.s.open).toBe(true);
    while (p.waiting("page_state").length > 0) await p.answer("page_state", p.lookup());
    expect(p.waiting("page_import")).toHaveLength(0);
  });

  test("another account while a video is on screen closes the panel: what it showed was the old one's", async () => {
    const p = page();
    await p.started({ video: summary() });
    p.session.setOpen(true);
    p.session.reset();
    expect(p.s.open).toBe(false);
    expect(p.s.video).toBeNull();
  });
});

describe("the page moves to another video", () => {
  test("the old video's reads are dropped at once and the new page is looked up without waiting for them", async () => {
    const p = page();
    await p.started({ video: summary() });
    p.session.setOpen(true);
    const old = [
      ...p.waiting("panel_video"),
      ...p.waiting("panel_transcript"),
      ...p.waiting("panel_notes"),
    ];
    expect(old).toHaveLength(3);
    p.goTo(PAGE_B);
    p.session.navigated();
    // Dropped on their way to the server, and nothing of the old video left on screen.
    expect(old.every((request) => request.signal?.aborted)).toBe(true);
    expect(p.s.video).toBeNull();
    expect(p.s.page?.pageUrl).toBe(PAGE_B);
    // The lookup for the new page is already out, with the old reads still unanswered.
    expect(p.waiting("page_state")).toHaveLength(1);
    // Whatever the old requests still answer is not shown.
    await p.answer("panel_transcript", {
      ok: true,
      value: { segments: segments("A 的原文"), revision: 2 },
    });
    await p.answer("panel_notes", { ok: true, value: notes("# A 的笔记") });
    await p.answer("panel_video", { ok: true, value: detail() });
    expect(p.s.video).toBeNull();
    expect(p.s.paragraphs).toBeNull();
    expect(p.s.notes).toBeNull();
    // And the new video is read as soon as its lookup answers.
    await p.answer(
      "page_state",
      p.lookup({ video: summary({ id: "b", title: "视频 B", sourceUrl: PAGE_B }) }),
    );
    expect(p.s.video?.title).toBe("视频 B");
    expect(p.waiting("panel_transcript").map((request) => request.message)).toEqual([
      { type: "panel_transcript", videoId: "b", revision: 2 },
    ]);
  });

  test("a lookup answered for the address the tab had a moment ago is not taken for the new page", async () => {
    const p = page();
    await p.started();
    p.goTo(PAGE_B);
    p.session.navigated();
    const stale = { ...p.lookup({ video: summary() }), page: recognizePage(PAGE_A) };
    await p.answer("page_state", stale);
    expect(p.s.tab).toBeNull();
    expect(p.s.video).toBeNull();
    await p.advance(BUSY_MS);
    expect(p.waiting("page_state")).toHaveLength(1);
  });

  test("an action's late answer for the old video changes nothing on the new one", async () => {
    const p = page();
    await p.started({ video: summary({ notes: { state: "none" } }) });
    p.session.setOpen(true);
    await p.answer("panel_video", { ok: true, value: detail({ notes: { state: "none" } }) });
    p.session.runAction("regenerate_notes");
    p.goTo(PAGE_B);
    p.session.navigated();
    await p.answer("video_action", { ok: true, value: summary({ notes: { state: "queued" } }) });
    expect(p.s.video).toBeNull();
    expect(p.s.busy).toBeNull();
  });
});

describe("requests that get no answer", () => {
  test("stored preferences that never arrive leave the defaults, launcher and all", async () => {
    const p = page();
    p.session.start();
    expect(p.s.prefsKnown).toBe(false);
    await p.fail("prefs_get", new NoAnswer());
    // The launcher waits for the preferences (it may be switched off); not for good.
    expect(p.s.prefsKnown).toBe(true);
    expect(p.s.prefs.launcher).toBe(true);
    expect(p.s.stale).toBe(false);
    // Only an extension that is gone from under the page is something else.
    const gone = page();
    gone.session.start();
    await gone.fail("prefs_get", new StaleExtension());
    expect(gone.s.stale).toBe(true);
  });

  test("a status read that timed out says so and is made again at the busy rhythm, not after half a minute", async () => {
    const p = page();
    await p.started({ video: summary() });
    p.session.setOpen(true);
    await p.answer("panel_video", { ok: false, message: "连接慢", transient: "slow" });
    expect(p.s.problem?.transient).toBe("slow");
    // What was on screen stays there.
    expect(p.s.video?.title).toBe("视频 A");
    await p.advance(BUSY_MS);
    expect(p.waiting("panel_video")).toHaveLength(1);
    await p.answer("panel_video", { ok: true, value: detail() });
    expect(p.s.problem).toBeNull();
  });

  test("a first lookup that never answers leaves the launcher saying so, and is made again soon", async () => {
    const p = page();
    p.session.start();
    await p.answer("prefs_get", { launcher: true, panelPosition: null });
    await p.fail("page_state", new NoAnswer());
    expect(p.s.problem?.transient).toBe("slow");
    await p.advance(BUSY_MS);
    expect(p.waiting("page_state")).toHaveLength(1);
    await p.answer("page_state", p.lookup());
    expect(p.s.problem).toBeNull();
  });

  test("a server that stays away is asked less and less often; a refused token only now and then", async () => {
    const p = page();
    await p.started({ video: summary() });
    p.session.setOpen(true);
    const down = { ok: false as const, message: "连不上", transient: "unreachable" as const };
    for (let i = 0; i < 3; i++) {
      await p.answer("panel_video", down);
      await p.advance(BUSY_MS);
    }
    // Third failure in a row: no longer every three seconds.
    expect(p.waiting("panel_video")).toHaveLength(0);
    await p.advance(IDLE_MS);
    await p.answer("panel_video", { ok: false, message: "令牌无效", code: "unauthorized" });
    await p.advance(BUSY_MS * 4);
    expect(p.waiting("panel_video")).toHaveLength(0);
    await p.advance(IDLE_MS);
    expect(p.waiting("panel_video")).toHaveLength(1);
  });

  test("a transcript read that failed is tried again within seconds, and 「重试」 tries it now", async () => {
    const p = page();
    await p.started({ video: summary() });
    p.session.setOpen(true);
    await p.answer("panel_notes", { ok: true, value: notes("# 笔记") });
    await p.answer("panel_video", { ok: true, value: detail() });
    await p.answer("panel_transcript", { ok: false, message: "连不上", transient: "unreachable" });
    expect(p.s.transcriptProblem?.message).toBe("连不上");
    // Not again in the same breath…
    expect(p.waiting("panel_transcript")).toHaveLength(0);
    // …but long before the idle status poll would have come round.
    await p.advance(BUSY_MS);
    expect(p.waiting("panel_transcript")).toHaveLength(1);
    await p.answer("panel_transcript", { ok: false, message: "连不上", transient: "unreachable" });
    p.session.retryReads();
    expect(p.waiting("panel_transcript")).toHaveLength(1);
    await p.answer("panel_transcript", {
      ok: true,
      value: { segments: segments("你好"), revision: 2 },
    });
    expect(p.s.transcriptProblem).toBeNull();
    expect(p.s.paragraphs).toHaveLength(1);
  });

  test("「没等到回音」 goes once the video shows the page was handed over after all", async () => {
    const p = page();
    await p.started();
    p.session.launch();
    // The worker stopped mid-import, but the server had the request.
    await p.fail("page_import", new NoAnswer());
    expect(p.s.actionError?.message).toBe(NO_ANSWER);
    const transcribing = summary({
      transcriptRevision: null,
      transcript: { state: "transcribing", progress: 5 },
      notes: { state: "waiting" },
    });
    // The lookup asked before the import ended is thrown away; the one asked after it counts.
    while (p.waiting("page_state").length > 0) {
      await p.answer("page_state", p.lookup({ video: transcribing }));
    }
    expect(p.s.video?.transcript.state).toBe("transcribing");
    expect(p.s.actionError).toBeNull();
  });

  test("handing a failed video over again: why it did not work stays while the video is still failed", async () => {
    const p = page("https://appabc123xyz.h5.xet.pomoho.com/p/course/video/v_64f0a1b2c3d4e5");
    const failed = {
      state: "failed" as const,
      error: { code: "source_unavailable" as const, detail: null },
    };
    const video = summary({ platform: "xiaoe", transcript: failed, notes: { state: "waiting" } });
    await p.started({ video });
    p.session.setOpen(true);
    const record = detail({ ...video, transcribeAgain: false });
    await p.answer("panel_video", { ok: true, value: record });
    p.session.importPage();
    await p.answer("page_import", { ok: false, message: "还没有从页面读到这节课的音频地址" });
    expect(p.s.actionError?.message).toBe("还没有从页面读到这节课的音频地址");
    await p.answer("panel_video", { ok: true, value: record });
    expect(p.s.actionError?.message).toBe("还没有从页面读到这节课的音频地址");
  });

  test("the same goes for 「重新转录」 once it is under way; a refusal the state does not answer stays", async () => {
    const failed = {
      state: "failed" as const,
      error: { code: "asr_failed" as const, detail: null },
    };
    const p = page();
    await p.started({ video: summary({ transcript: failed, notes: { state: "waiting" } }) });
    p.session.setOpen(true);
    await p.answer("panel_video", {
      ok: true,
      value: detail({ transcript: failed, notes: { state: "waiting" } }),
    });
    p.session.runAction("retry");
    await p.fail("video_action", new NoAnswer());
    expect(p.s.actionError?.action).toBe("retry");
    // Read again at once: still failed, so the message stays…
    await p.answer("panel_video", {
      ok: true,
      value: detail({ transcript: failed, notes: { state: "waiting" } }),
    });
    expect(p.s.actionError?.action).toBe("retry");
    // …until the record shows the video queued again.
    await p.advance(IDLE_MS);
    await p.answer("panel_video", {
      ok: true,
      value: detail({ transcript: { state: "queued", position: 1 }, notes: { state: "waiting" } }),
    });
    expect(p.s.actionError).toBeNull();
  });

  test("and for notes once they are queued, not while there are still none", async () => {
    const p = page();
    await p.started({ video: summary({ notes: { state: "none" } }) });
    p.session.setOpen(true);
    await p.answer("panel_video", { ok: true, value: detail({ notes: { state: "none" } }) });
    p.session.runAction("regenerate_notes");
    await p.fail("video_action", new NoAnswer());
    await p.answer("panel_video", { ok: true, value: detail({ notes: { state: "none" } }) });
    expect(p.s.actionError?.action).toBe("regenerate_notes");
    await p.advance(IDLE_MS);
    await p.answer("panel_video", { ok: true, value: detail({ notes: { state: "queued" } }) });
    expect(p.s.actionError).toBeNull();
  });

  test("an action whose answer never comes frees the button and looks at the state again", async () => {
    const p = page();
    await p.started({ video: summary({ notes: { state: "none" } }) });
    p.session.setOpen(true);
    await p.answer("panel_video", { ok: true, value: detail({ notes: { state: "none" } }) });
    p.session.runAction("regenerate_notes");
    expect(p.s.busy).toBe("regenerate_notes");
    await p.fail("video_action", new NoAnswer());
    expect(p.s.busy).toBeNull();
    expect(p.s.stale).toBe(false);
    expect(p.s.actionError?.action).toBe("regenerate_notes");
    expect(p.waiting("panel_video")).toHaveLength(1);
  });

  test("only an extension that is gone from under the page asks for a reload", async () => {
    // The worker stopped in the middle of an import: say so, and let the person try again.
    const stopped = page();
    await stopped.started();
    stopped.session.launch();
    await stopped.fail("page_import", new NoAnswer());
    expect(stopped.s.stale).toBe(false);
    expect(stopped.s.busy).toBeNull();
    expect(stopped.s.actionError?.action).toBe("import");

    const p = page();
    await p.started();
    p.session.launch();
    await p.fail("page_import", new StaleExtension());
    expect(p.s.stale).toBe(true);
  });

  test("a status answer asked for before an action ended does not undo what the action said", async () => {
    const p = page();
    await p.started({ video: summary({ notes: { state: "none" } }) });
    p.session.setOpen(true);
    await p.answer("panel_video", { ok: true, value: detail({ notes: { state: "none" } }) });
    await p.advance(IDLE_MS);
    // The poll is out; the person clicks 「生成笔记」; the action answers first.
    expect(p.waiting("panel_video")).toHaveLength(1);
    p.session.runAction("regenerate_notes");
    await p.answer("video_action", { ok: true, value: summary({ notes: { state: "queued" } }) });
    expect(p.s.video?.notes.state).toBe("queued");
    await p.answer("panel_video", { ok: true, value: detail({ notes: { state: "none" } }) });
    expect(p.s.video?.notes.state).toBe("queued");
    // It is asked again right away instead.
    expect(p.waiting("panel_video")).toHaveLength(1);
  });
});
