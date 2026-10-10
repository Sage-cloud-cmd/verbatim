import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { VideoDetail } from "@verbatim/contract";
import { createElement, type FunctionComponent } from "react";
import { openPage, untyped } from "../../testing/page";
// For the globals YouTube's script sets, which the tests stand in for.
import type {} from "./youtubeApi";

const page = await openPage();
afterAll(page.close);
type Control = { kind: string; seek: (ms: number) => "done" | "unsupported" };
const { Player } = (await import(untyped("./Player.tsx"))) as {
  Player: FunctionComponent<{
    video: VideoDetail;
    initialMs: number | undefined;
    onControl: (control: Control | null) => void;
    onPosition: (ms: number) => void;
  }>;
};

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  delete globalThis.YT;
  delete globalThis.onYouTubeIframeAPIReady;
});
const wait = (ms: number) => page.elapse(ms, (step) => jest.advanceTimersByTime(step));

function video(platform: VideoDetail["platform"], sourceUrl: string): VideoDetail {
  return {
    id: "v1",
    title: "一个视频",
    platform,
    sourceUrl,
    durationMs: 600_000,
    createdAt: "2026-10-01T00:00:00.000Z",
    transcript: { state: "ready" },
    notes: { state: "none" },
    coverUrl: null,
    language: "zh",
    transcriptInfo: { origin: "asr", engine: null, segmentCount: 40, revision: 1 },
    media: { available: false, expiresAt: null },
    transcribeAgain: false,
    notesDraft: null,
    notesThinking: null,
  };
}

async function openPlayer(of: VideoDetail) {
  let control: Control | null = null;
  const view = await page.mount(
    createElement(Player, {
      video: of,
      initialMs: undefined,
      onControl: (next) => {
        control = next;
      },
      onPosition: () => {},
    }),
  );
  return {
    container: view.container,
    text: () => view.container.textContent ?? "",
    /** A click on a timestamp, as the page passes it to the player; null: there is no player. */
    async seek(ms: number) {
      const answers: (string | null)[] = [];
      await page.settle(() => {
        answers.push(control?.seek(ms) ?? null);
      });
      return answers[0] ?? null;
    },
  };
}

// ---------------------------------------------------------------- Bilibili

const BILI = video("bilibili", "https://www.bilibili.com/video/BV1GJ411x7h7");

/** The embed's own window, as far as the page may touch it: only its location can be replaced. */
function frameWindow(frame: Element, replace: (url: string) => void) {
  Object.defineProperty(frame, "contentWindow", {
    configurable: true,
    value: { location: { replace } },
  });
}

test("a jump in the Bilibili player replaces the frame's page, leaving the frame and Back alone", async () => {
  const player = await openPlayer(BILI);
  const frame = player.container.querySelector("iframe") as HTMLIFrameElement;
  const opened = frame.getAttribute("src");
  const replaced: string[] = [];
  frameWindow(frame, (url) => replaced.push(url));

  expect(await player.seek(95_000)).toBe("done");
  expect(replaced).toHaveLength(1);
  expect(replaced[0]).toContain("bvid=BV1GJ411x7h7");
  expect(replaced[0]).toContain("t=95");
  expect(replaced[0]).toContain("autoplay=1");
  // Giving a loaded frame another `src` is what adds a history entry.
  expect(player.container.querySelector("iframe")).toBe(frame);
  expect(frame.getAttribute("src")).toBe(opened);
});

test("the same timestamp again does not start a load that is still under way over", async () => {
  const player = await openPlayer(BILI);
  const frame = player.container.querySelector("iframe") as HTMLIFrameElement;
  const replaced: string[] = [];
  frameWindow(frame, (url) => replaced.push(url));

  await player.seek(95_000);
  await player.seek(95_000);
  await player.seek(95_400);
  expect(replaced).toHaveLength(1);
  await player.seek(200_000);
  expect(replaced).toHaveLength(2);

  // Once it has loaded, the same timestamp means "back to there".
  await player.seek(95_000);
  await page.fire(frame, "load");
  await player.seek(95_000);
  expect(replaced).toHaveLength(4);

  // And a load that never finishes does not swallow the timestamp for good.
  await wait(6_000);
  await player.seek(95_000);
  expect(replaced).toHaveLength(5);
});

test("a frame whose location cannot be replaced is swapped for a new one at the new time", async () => {
  const player = await openPlayer(BILI);
  const frame = player.container.querySelector("iframe") as HTMLIFrameElement;
  frameWindow(frame, () => {
    throw new Error("blocked");
  });

  expect(await player.seek(95_000)).toBe("done");
  const frames = [...player.container.querySelectorAll("iframe")];
  expect(frames).toHaveLength(1);
  // A new element's first load adds no history entry either.
  expect(frames[0]).not.toBe(frame);
  expect(frames[0]?.getAttribute("src")).toContain("t=95");
});

// ---------------------------------------------------------------- YouTube

const YOUTUBE = video("youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
const apiScript = () => page.document.head.querySelector("script[src*='youtube.com']");

class FakePlayer {
  static made: FakePlayer[] = [];
  calls: string[] = [];
  constructor(
    readonly seat: HTMLElement,
    readonly options: { events?: { onReady?: () => void } },
  ) {
    FakePlayer.made.push(this);
  }
  seekTo(seconds: number) {
    this.calls.push(`seekTo ${seconds}`);
  }
  playVideo() {
    this.calls.push("play");
  }
  getCurrentTime() {
    return 0;
  }
  destroy() {}
}

test("a YouTube script that fails to load gives way to the source link at once", async () => {
  const player = await openPlayer(YOUTUBE);
  expect(player.text()).toContain("正在载入 YouTube 播放器");
  // No toast about "no audio" in the meantime: the loading player takes the click.
  expect(await player.seek(42_000)).toBe("done");

  await page.fire(apiScript() as Element, "error");
  expect(player.text()).toContain("播放器加载失败，已改为原站链接。");
  expect(player.text()).not.toContain("正在载入");
});

test("a YouTube script that never answers gives way after the wait, not before", async () => {
  const player = await openPlayer(YOUTUBE);
  await wait(7_000);
  expect(player.text()).toContain("正在载入 YouTube 播放器");
  await wait(1_500);
  expect(player.text()).toContain("播放器加载失败，已改为原站链接。");
});

test("a timestamp clicked while the YouTube player loads is where it starts", async () => {
  const player = await openPlayer(YOUTUBE);
  expect(await player.seek(42_000)).toBe("done");
  expect(await player.seek(61_000)).toBe("done");

  // The script arrives, then the player inside the frame says it is ready.
  await page.settle(() => {
    globalThis.YT = { Player: FakePlayer };
    globalThis.onYouTubeIframeAPIReady?.();
  });
  const made = FakePlayer.made.at(-1);
  expect(made).toBeDefined();
  expect(player.text()).toContain("正在载入 YouTube 播放器");
  await page.settle(() => made?.options.events?.onReady?.());
  expect(player.text()).not.toContain("正在载入");
  expect(made?.calls).toEqual(["seekTo 61", "play"]);

  expect(await player.seek(5_000)).toBe("done");
  expect(made?.calls).toEqual(["seekTo 61", "play", "seekTo 5", "play"]);
});
