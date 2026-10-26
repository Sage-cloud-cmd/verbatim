import { describe, expect, test } from "bun:test";
import { type MediaEnvelope, publishCaptures } from "../capture/hook";
import { xiaoeSighting } from "../capture/media";
import { recognizePage, type VideoPage } from "../capture/pages";
import {
  createMediaRelay,
  type MissStore,
  mediaImport,
  type RelayOutcome,
  XIAOE_PLAY_FIRST,
  XIAOE_STILL_NO_AUDIO,
} from "./media-relay";

const LESSON = "v_64f0a1b2c3d4e5";
const mp3 = (sign: string) => `https://encrypt-k-vod.xet.tech/9764/audio/lesson.mp3?sign=${sign}`;
const details = (audio: string | null, id = LESSON) => ({
  data: {
    video_info: {
      resource_id: id,
      title: "第一课",
      video_length: 1800,
      ...(audio ? { video_audio_url: audio } : { video_urls: "encrypted.m3u8" }),
    },
  },
});

/**
 * A 小鹅通 page: the main-world hook and the content script's relay, wired to each other the way
 * `postMessage` wires them, with timers the test fires. `hook: false` is a page opened before the
 * extension was installed: nothing answers.
 */
function lessonPage({ hook = true, misses }: { hook?: boolean; misses?: MissStore } = {}) {
  const timers = new Map<number, { ms: number; run: () => void }>();
  let next = 1;
  let asked: (videoId: string) => void = () => undefined;
  const relay = createMediaRelay("xiaoe", {
    post: (envelope) => {
      if (hook && envelope.type === "request") asked(envelope.videoId);
    },
    setTimeout: (run, ms) => {
      timers.set(next, { ms, run });
      return next++;
    },
    clearTimeout: (handle) => void timers.delete(handle as number),
    ...(misses ? { misses } : {}),
  });
  const pageLoads = publishCaptures("xiaoe", xiaoeSighting, {
    // Across the worlds only a copy travels.
    post: (envelope: MediaEnvelope) => relay.receive(JSON.parse(JSON.stringify(envelope))),
    listen: (handler) => {
      asked = handler;
    },
  });
  /** What the relay says, and whether it has said it yet. */
  const ask = (fresh = false) => {
    const answer: { outcome: RelayOutcome | "pending" } = { outcome: "pending" };
    void relay.captureFor(LESSON, fresh).then((outcome) => {
      answer.outcome = outcome;
    });
    return answer;
  };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** Lets every timer of at most `ms` run out. */
  const wait = async (ms: number) => {
    for (const [id, timer] of [...timers]) {
      if (timer.ms <= ms) {
        timers.delete(id);
        timer.run();
      }
    }
    await settled();
  };
  return { relay, pageLoads, ask, wait, settled };
}

describe("what a 小鹅通 page has to offer", () => {
  test("the audio address it loaded, at once", async () => {
    const page = lessonPage();
    page.pageLoads(details(mp3("a")));
    const answer = page.ask();
    await page.settled();
    expect(answer.outcome).toMatchObject({ kind: "found", capture: { mediaUrl: mp3("a") } });
  });

  test("a lesson without separate audio is said to be one at once, not after a wait", async () => {
    // The reported dead end: eight seconds, then "refresh the page", for ever.
    const page = lessonPage();
    page.pageLoads(details(null));
    const answer = page.ask();
    await page.settled();
    expect(answer.outcome).toEqual({ kind: "unusable" });
  });

  test("details that arrive while the relay is waiting end the wait", async () => {
    const page = lessonPage();
    const answer = page.ask();
    await page.wait(500);
    // The hook is there and has seen nothing yet: the page gets its few seconds.
    expect(answer.outcome).toBe("pending");
    page.pageLoads(details(mp3("a")));
    await page.settled();
    expect(answer.outcome).toMatchObject({ kind: "found" });
  });

  test("a page that never loads the details, and a page without the hook, are told apart", async () => {
    const quiet = lessonPage();
    const unseen = quiet.ask();
    await quiet.wait(500);
    expect(unseen.outcome).toBe("pending");
    await quiet.wait(8_000);
    expect(unseen.outcome).toEqual({ kind: "unseen" });

    // Opened before the extension was installed: said after half a second, not eight.
    const old = lessonPage({ hook: false });
    const nohook = old.ask();
    await old.wait(500);
    expect(nohook.outcome).toEqual({ kind: "nohook" });
  });

  test("an address the server turned down is not offered again; a new one is", async () => {
    const page = lessonPage();
    page.pageLoads(details(mp3("expired")));
    await page.settled();
    expect((await page.relay.captureFor(LESSON)).kind).toBe("found");
    // A failure that says nothing about the address (too many jobs): the same one may go again.
    expect((await page.relay.captureFor(LESSON)).kind).toBe("found");
    page.relay.refuse(LESSON);
    const again = page.ask();
    await page.settled();
    expect(again.outcome).toEqual({ kind: "spent" });
    // The page loaded the lesson again and got a new signature.
    page.pageLoads(details(mp3("new")));
    expect(await page.relay.captureFor(LESSON)).toMatchObject({
      kind: "found",
      capture: { mediaUrl: mp3("new") },
    });
  });

  test("handing over again after a failure skips what was offered before, not what was not", async () => {
    const page = lessonPage();
    page.pageLoads(details(mp3("a")));
    // A page just reloaded: its address has never been offered, so it is good to go.
    expect((await page.relay.captureFor(LESSON, true)).kind).toBe("found");
    // The same page a second time: that address went into the import that failed.
    const second = page.ask(true);
    await page.settled();
    expect(second.outcome).toEqual({ kind: "spent" });
  });

  test("what the page posts for another lesson, or with an address that is not audio, is not used", async () => {
    const page = lessonPage();
    const forged = {
      source: "verbatim-media",
      type: "capture",
      platform: "xiaoe",
      capture: { videoId: LESSON, title: "x", mediaUrl: "https://evil.example.com/a.mp3" },
    };
    page.relay.receive(forged);
    page.pageLoads(details(mp3("b"), "v_other0000000"));
    const answer = page.ask();
    await page.wait(8_000);
    expect(answer.outcome).toEqual({ kind: "unseen" });
  });
});

describe("a 小鹅通 lesson whose address cannot be read, again", () => {
  /** The tab's session storage: one per tab, kept across reloads. */
  const tab = (): MissStore => {
    const counts = new Map<string, number>();
    return {
      read: (videoId) => counts.get(videoId) ?? 0,
      write: (videoId, count) => void counts.set(videoId, count),
    };
  };
  const xiaoe = recognizePage(
    `https://appabc123xyz.h5.xet.pomoho.com/p/course/video/${LESSON}`,
  ) as Extract<VideoPage, { platform: "xiaoe" }>;
  const message = (outcome: RelayOutcome, misses: number, played = true) => {
    const result = mediaImport(xiaoe, outcome, undefined, misses, played);
    return result.ok ? "" : result.message;
  };

  test("counts the misses in a row across a reload of the tab, and forgets them once one is found", async () => {
    const misses = tab();
    const first = lessonPage({ misses });
    const answer = first.ask();
    await first.wait(8_000);
    expect(answer.outcome).toEqual({ kind: "unseen" });
    expect(first.relay.misses(LESSON)).toBe(1);
    // The person reloads, as told: the page is new, the tab is not.
    const reloaded = lessonPage({ misses });
    const again = reloaded.ask();
    await reloaded.wait(8_000);
    expect(reloaded.relay.misses(LESSON)).toBe(2);
    expect(again.outcome).toEqual({ kind: "unseen" });
    // This time the page loaded it.
    reloaded.pageLoads(details(mp3("a")));
    await reloaded.relay.captureFor(LESSON);
    expect(reloaded.relay.misses(LESSON)).toBe(0);
  });

  test("by default the count lives in the tab's session storage, and what the page left there is checked", async () => {
    const items = new Map<string, string>();
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    };
    const global = globalThis as { sessionStorage?: unknown };
    global.sessionStorage = storage;
    try {
      // Whatever the page itself put under the key is no count.
      items.set("verbatim:media-misses", JSON.stringify({ [LESSON]: 7 }));
      const first = lessonPage();
      first.ask();
      await first.wait(8_000);
      expect(first.relay.misses(LESSON)).toBe(1);
      const reloaded = lessonPage();
      reloaded.ask();
      await reloaded.wait(8_000);
      expect(reloaded.relay.misses(LESSON)).toBe(2);
      // Ids and counts only: no address is ever written there.
      expect(items.get("verbatim:media-misses")).toBe(JSON.stringify([[LESSON, 2]]));
    } finally {
      delete global.sessionStorage;
    }
  });

  test("the first miss says to wait or reload; the second says why it may be, and what to do instead", () => {
    for (const outcome of [{ kind: "unseen" }, { kind: "spent" }, { kind: "nohook" }] as const) {
      expect(message(outcome, 1)).toContain("刷新");
      expect(message(outcome, 1)).not.toBe(XIAOE_STILL_NO_AUDIO);
      expect(message(outcome, 2)).toBe(XIAOE_STILL_NO_AUDIO);
    }
    expect(XIAOE_STILL_NO_AUDIO).toContain("没登录");
    expect(XIAOE_STILL_NO_AUDIO).toContain("没买这节课");
    expect(XIAOE_STILL_NO_AUDIO).toContain("上传");
    // Refreshed and clicked again straight away, the video never played: that is the likely reason
    // and comes first, before blaming the login, the purchase or the site.
    for (const outcome of [{ kind: "unseen" }, { kind: "nohook" }, { kind: "spent" }] as const) {
      const unplayed = message(outcome, 2, false);
      expect(unplayed).toBe(XIAOE_PLAY_FIRST);
      expect(message(outcome, 1, false)).not.toBe(XIAOE_PLAY_FIRST);
    }
    expect(XIAOE_PLAY_FIRST.indexOf("先让视频播放几秒")).toBeGreaterThan(-1);
    expect(XIAOE_PLAY_FIRST.indexOf("先让视频播放几秒")).toBeLessThan(
      XIAOE_PLAY_FIRST.indexOf("没登录"),
    );
    expect(XIAOE_PLAY_FIRST).toContain("上传");
    // A lesson that has no separate audio already says what to do, the first time.
    expect(message({ kind: "unusable" }, 3)).toContain("上传");
    expect(message({ kind: "unusable" }, 3)).not.toBe(XIAOE_STILL_NO_AUDIO);
  });
});

describe("the import a page offers", () => {
  const xiaoe = recognizePage(
    `https://appabc123xyz.h5.xet.pomoho.com/p/course/video/${LESSON}`,
  ) as Extract<VideoPage, { platform: "xiaoe" }>;
  const douyin = recognizePage("https://www.douyin.com/video/7400000000000000001") as Extract<
    VideoPage,
    { platform: "douyin" }
  >;
  const without: RelayOutcome[] = [
    { kind: "unusable" },
    { kind: "spent" },
    { kind: "unseen" },
    { kind: "nohook" },
  ];

  test("Douyin without a readable address still goes over, as its link", () => {
    for (const outcome of without) {
      expect(mediaImport(douyin, outcome, undefined)).toEqual({
        ok: true,
        value: { kind: "link", pageUrl: "https://www.douyin.com/video/7400000000000000001" },
      });
    }
  });

  test("a 小鹅通 lesson without one says why, each way differently, and never offers a link", () => {
    const messages = without.map((outcome) => {
      const result = mediaImport(xiaoe, outcome, undefined);
      return result.ok ? "" : result.message;
    });
    expect(messages.every((message) => message !== "")).toBe(true);
    expect(new Set(messages).size).toBe(without.length);
    // Refreshing cannot give a lesson an audio address it does not have.
    expect(messages[0]).not.toContain("刷新");
  });

  test("the address found goes into the request and nowhere else", () => {
    const capture = { videoId: LESSON, title: "第一课", durationMs: 1_800_000, mediaUrl: mp3("a") };
    expect(mediaImport(xiaoe, { kind: "found", capture }, "https://img.example.com/c.jpg")).toEqual(
      {
        ok: true,
        value: {
          kind: "media",
          pageUrl: xiaoe.pageUrl,
          title: "第一课",
          durationMs: 1_800_000,
          mediaUrl: mp3("a"),
          coverUrl: "https://img.example.com/c.jpg",
        },
      },
    );
  });
});
