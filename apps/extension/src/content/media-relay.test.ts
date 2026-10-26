import { describe, expect, test } from "bun:test";
import { type MediaEnvelope, publishCaptures } from "../capture/hook";
import { douyinSighting } from "../capture/media";
import { recognizePage, type VideoPage } from "../capture/pages";
import { createMediaRelay, mediaImport, type RelayOutcome } from "./media-relay";

const VIDEO = "7400000000000000001";
const audio = (sign: string) =>
  `https://v26-web.douyinvod.com/abc/media-audio-und-mp4a/?sig=${sign}`;
const details = (url: string | null, id = VIDEO) => ({
  aweme_detail: {
    aweme_id: id,
    desc: "一条视频",
    duration: 15_234,
    video: { bit_rate_audio: url ? [{ audio_meta: { url_list: [url] } }] : [] },
  },
});

/**
 * A Douyin page: the main-world hook and the content script's relay, wired to each other the way
 * `postMessage` wires them, with timers the test fires. `hook: false` is a page opened before the
 * extension was installed: nothing answers.
 */
function videoPage({ hook = true }: { hook?: boolean } = {}) {
  const timers = new Map<number, { ms: number; run: () => void }>();
  let next = 1;
  let asked: (videoId: string) => void = () => undefined;
  const relay = createMediaRelay("douyin", {
    post: (envelope) => {
      if (hook && envelope.type === "request") asked(envelope.videoId);
    },
    setTimeout: (run, ms) => {
      timers.set(next, { ms, run });
      return next++;
    },
    clearTimeout: (handle) => void timers.delete(handle as number),
  });
  const pageLoads = publishCaptures("douyin", douyinSighting, {
    // Across the worlds only a copy travels.
    post: (envelope: MediaEnvelope) => relay.receive(JSON.parse(JSON.stringify(envelope))),
    listen: (handler) => {
      asked = handler;
    },
  });
  /** What the relay says, and whether it has said it yet. */
  const ask = (fresh = false) => {
    const answer: { outcome: RelayOutcome | "pending" } = { outcome: "pending" };
    void relay.captureFor(VIDEO, fresh).then((outcome) => {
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

describe("what a Douyin page has to offer", () => {
  test("the audio address it loaded, at once", async () => {
    const page = videoPage();
    page.pageLoads(details(audio("a")));
    const answer = page.ask();
    await page.settled();
    expect(answer.outcome).toMatchObject({ kind: "found", capture: { mediaUrl: audio("a") } });
  });

  test("a video without separate audio is said to be one at once, not after a wait", async () => {
    // Not after a wait for details that already said there is none.
    const page = videoPage();
    page.pageLoads(details(null));
    const answer = page.ask();
    await page.settled();
    expect(answer.outcome).toEqual({ kind: "unusable" });
  });

  test("details that arrive while the relay is waiting end the wait", async () => {
    const page = videoPage();
    const answer = page.ask();
    await page.wait(500);
    // The hook is there and has seen nothing yet: the page gets its few seconds.
    expect(answer.outcome).toBe("pending");
    page.pageLoads(details(audio("a")));
    await page.settled();
    expect(answer.outcome).toMatchObject({ kind: "found" });
  });

  test("a page that never loads the details, and a page without the hook, are told apart", async () => {
    const quiet = videoPage();
    const unseen = quiet.ask();
    await quiet.wait(500);
    expect(unseen.outcome).toBe("pending");
    await quiet.wait(3_000);
    expect(unseen.outcome).toEqual({ kind: "unseen" });

    // Opened before the extension was installed: said after half a second, not three.
    const old = videoPage({ hook: false });
    const nohook = old.ask();
    await old.wait(500);
    expect(nohook.outcome).toEqual({ kind: "nohook" });
  });

  test("an address the server turned down is not offered again; a new one is", async () => {
    const page = videoPage();
    page.pageLoads(details(audio("expired")));
    await page.settled();
    expect((await page.relay.captureFor(VIDEO)).kind).toBe("found");
    // A failure that says nothing about the address (too many jobs): the same one may go again.
    expect((await page.relay.captureFor(VIDEO)).kind).toBe("found");
    page.relay.refuse(VIDEO);
    const again = page.ask();
    await page.settled();
    expect(again.outcome).toEqual({ kind: "spent" });
    // The page loaded the video again and got a new signature.
    page.pageLoads(details(audio("new")));
    expect(await page.relay.captureFor(VIDEO)).toMatchObject({
      kind: "found",
      capture: { mediaUrl: audio("new") },
    });
  });

  test("handing over again after a failure skips what was offered before, not what was not", async () => {
    const page = videoPage();
    page.pageLoads(details(audio("a")));
    // A page just reloaded: its address has never been offered, so it is good to go.
    expect((await page.relay.captureFor(VIDEO, true)).kind).toBe("found");
    // The same page a second time: that address went into the import that failed.
    const second = page.ask(true);
    await page.settled();
    expect(second.outcome).toEqual({ kind: "spent" });
  });

  test("what the page posts for another video, or with an address that is not audio, is not used", async () => {
    const page = videoPage();
    const forged = {
      source: "verbatim-media",
      type: "capture",
      platform: "douyin",
      capture: { videoId: VIDEO, title: "x", mediaUrl: "https://evil.example.com/audio" },
    };
    page.relay.receive(forged);
    page.pageLoads(details(audio("b"), "7400000000000000999"));
    const answer = page.ask();
    await page.wait(3_000);
    expect(answer.outcome).toEqual({ kind: "unseen" });
  });
});

describe("the import a page offers", () => {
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

  test("without a readable address it still goes over, as its link", () => {
    for (const outcome of without) {
      expect(mediaImport(douyin, outcome, undefined)).toEqual({
        ok: true,
        value: { kind: "link", pageUrl: "https://www.douyin.com/video/7400000000000000001" },
      });
    }
  });

  test("the address found goes into the request and nowhere else", () => {
    const capture = { videoId: VIDEO, title: "一条视频", durationMs: 15_234, mediaUrl: audio("a") };
    expect(
      mediaImport(douyin, { kind: "found", capture }, "https://img.example.com/c.jpg"),
    ).toEqual({
      ok: true,
      value: {
        kind: "media",
        pageUrl: douyin.pageUrl,
        title: "一条视频",
        durationMs: 15_234,
        mediaUrl: audio("a"),
        coverUrl: "https://img.example.com/c.jpg",
      },
    });
  });
});
