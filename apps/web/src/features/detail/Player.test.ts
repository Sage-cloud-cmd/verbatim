import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { VideoDetail } from "@verbatim/contract";
import { createElement, type FunctionComponent } from "react";
import { openPage, untyped } from "../../testing/page";
// For the globals YouTube's script sets, which the tests stand in for.
import type {} from "./youtubeApi";

const page = await openPage();
afterAll(page.close);
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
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

function video(platform: VideoDetail["platform"], sourceUrl: string | null): VideoDetail {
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
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(Player, {
        video: of,
        initialMs: undefined,
        onControl: (next) => {
          control = next;
        },
        onPosition: () => {},
      }),
    ),
  );
  return {
    container: view.container,
    text: () => view.container.textContent ?? "",
    /** A click on the button that reads `name`. */
    async press(name: string) {
      const buttons = [...view.container.querySelectorAll("button")];
      const button = buttons.find((el) => el.textContent === name);
      if (!button) throw new Error(`no button reads ${name}`);
      await page.fire(button, "click");
    },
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
    readonly options: {
      events?: { onReady?: () => void; onError?: (event: { data?: number }) => void };
    },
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

// ---------------------------------------------------------------- only the source link is left

const scope = globalThis as unknown as Record<string, unknown>;
/** The tabs the page opens by itself, as `window.open` is asked for them. */
function watchTabs() {
  const opened: string[] = [];
  scope.open = (url: string) => {
    opened.push(url);
    return null;
  };
  return opened;
}
afterEach(() => {
  delete scope.open;
});
const sourceLink = (player: { container: HTMLElement }) =>
  player.container.querySelector(".player-card a") as HTMLAnchorElement;

test("a timestamp never opens a tab: the link to the original follows it, for the person to press", async () => {
  const opened = watchTabs();
  // YouTube answers, but this video may not be played on other sites. Its link, as copied from
  // YouTube, holds a time already.
  globalThis.YT = { Player: FakePlayer };
  const copied = video("youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=0s");
  const player = await openPlayer(copied);
  await page.settle(() => FakePlayer.made.at(-1)?.options.events?.onError?.({ data: 150 }));
  expect(sourceLink(player).getAttribute("href")).toBe(copied.sourceUrl);
  expect(sourceLink(player).textContent).toBe("在 YouTube 打开原视频 ↗");

  expect(await player.seek(185_000)).toBe("done");
  expect(opened).toEqual([]);
  expect(sourceLink(player).textContent).toBe("在 YouTube 打开 03:05 ↗");
  expect(sourceLink(player).getAttribute("href")).toContain("t=185s");

  expect(await player.seek(42_000)).toBe("done");
  expect(opened).toEqual([]);
  expect(sourceLink(player).textContent).toBe("在 YouTube 打开 00:42 ↗");
  expect(sourceLink(player).getAttribute("href")).toContain("t=42s");
});

test("a source whose links carry no time keeps its plain link, and promises none", async () => {
  const opened = watchTabs();
  const lesson = video("xiaoe", "https://appabc.h5.xiaoeknow.com/p/course/video/v_1");
  const player = await openPlayer(lesson);

  expect(await player.seek(185_000)).toBe("done");
  expect(opened).toEqual([]);
  expect(sourceLink(player).getAttribute("href")).toBe(lesson.sourceUrl);
  expect(sourceLink(player).textContent).toBe("在小鹅通打开原视频 ↗");
  expect(player.text()).not.toContain("03:05");
});

test("a 学丞 lesson has no player of its own: the kept audio plays, else a plain link with no time", async () => {
  const opened = watchTabs();
  const address = `https://img.ixuecheng.cn/upload/videos/2026/09/${"ab".repeat(16)}.mp4`;
  const lesson = video("xuecheng", address);
  const gone = await openPlayer(lesson);
  expect(await gone.seek(185_000)).toBe("done");
  expect(opened).toEqual([]);
  expect(sourceLink(gone).getAttribute("href")).toBe(address);
  expect(sourceLink(gone).textContent).toBe("在学丞打开原视频 ↗");
  expect(gone.text()).not.toContain("03:05");

  const withAudio = await openPlayer(kept(lesson));
  expect(audioOf(withAudio)).not.toBeNull();
  expect(withAudio.container.querySelector("iframe")).toBeNull();
});

// ---------------------------------------------------------------- the audio the server kept

const kept = (of: VideoDetail): VideoDetail => ({
  ...of,
  media: { available: true, expiresAt: "2027-04-06T00:00:00.000Z" },
});
const audioOf = (player: { container: HTMLElement }) =>
  player.container.querySelector("audio") as (HTMLAudioElement & { plays?: number }) | null;
// linkedom's <audio> is a plain element: enough of one to be told to play.
const elements = (page.window as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement
  .prototype as unknown as Record<string, unknown>;
beforeEach(() => {
  elements.play = function (this: { plays?: number }) {
    this.plays = (this.plays ?? 0) + 1;
    return Promise.resolve();
  };
});
afterEach(() => {
  delete elements.play;
});

test("audio that did not load is still offered, with a way to try again, and is not called deleted", async () => {
  const player = await openPlayer(kept(video("upload", null)));
  const first = audioOf(player);
  await page.fire(first as Element, "error");
  expect(player.text()).toContain("音频没加载出来");
  expect(player.text()).not.toContain("已经删除");
  expect(player.text()).not.toContain("已改为原站链接");

  await player.press("重试");
  expect(audioOf(player)).not.toBeNull();
  expect(audioOf(player)).not.toBe(first);
  expect(player.text()).not.toContain("音频没加载出来");
});

test("a timestamp clicked over audio that did not load tries again and plays from there", async () => {
  const player = await openPlayer(kept(video("upload", null)));
  await page.fire(audioOf(player) as Element, "error");

  expect(await player.seek(95_000)).toBe("done");
  expect(audioOf(player)?.currentTime).toBe(95);
  expect(audioOf(player)?.plays).toBe(1);
});

// ---------------------------------------------------------------- the platform's player or the audio

const TO_AUDIO = "改用音频播放（可精确跳转）";
const TO_EMBED = "改用原站播放器";
const frameOf = (player: { container: HTMLElement }) => player.container.querySelector("iframe");

/** This browser's storage, which a test can also close (private browsing). */
function browserStorage() {
  const held = new Map<string, string>();
  const storage = {
    closed: false,
    getItem(key: string) {
      if (storage.closed) throw new Error("storage is closed");
      return held.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (storage.closed) throw new Error("storage is closed");
      held.set(key, value);
    },
  };
  return storage;
}
let storage = browserStorage();
beforeEach(() => {
  storage = browserStorage();
  scope.localStorage = storage;
  scope.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
});
afterEach(() => {
  delete scope.localStorage;
  delete scope.ResizeObserver;
});

test("the other player takes over where the person was, not at 00:00", async () => {
  const player = await openPlayer(kept(BILI));
  await player.seek(248_000);
  await player.press(TO_AUDIO);
  expect(frameOf(player)).toBeNull();
  expect(audioOf(player)?.currentTime).toBe(248);

  await player.seek(300_000);
  await player.press(TO_EMBED);
  expect(audioOf(player)).toBeNull();
  expect(frameOf(player)?.getAttribute("src")).toContain("t=300");
});

test("audio told where to be before it knows its length is told again once it does", async () => {
  const player = await openPlayer(kept(BILI));
  await player.seek(248_000);
  await player.press(TO_AUDIO);
  const audio = audioOf(player) as HTMLAudioElement;
  // What a browser that dropped the position reports.
  audio.currentTime = 0;
  await page.fire(audio, "loadedmetadata");
  expect(audio.currentTime).toBe(248);

  // From then on the position is the listener's own: it is not pulled back.
  audio.currentTime = 12;
  await page.fire(audio, "loadedmetadata");
  expect(audio.currentTime).toBe(12);
});

test("which player was chosen is remembered in this browser, for every video that has both", async () => {
  const first = await openPlayer(kept(BILI));
  expect(frameOf(first)).not.toBeNull();
  await first.press(TO_AUDIO);

  const next = await openPlayer(kept(YOUTUBE));
  expect(audioOf(next)).not.toBeNull();
  expect(next.text()).not.toContain("正在载入 YouTube 播放器");
  await next.press(TO_EMBED);

  const later = await openPlayer(kept(BILI));
  expect(frameOf(later)).not.toBeNull();
  expect(audioOf(later)).toBeNull();
});

test("with this browser's storage closed the choice still works, for this page", async () => {
  storage.closed = true;
  const player = await openPlayer(kept(BILI));
  await player.press(TO_AUDIO);
  expect(audioOf(player)).not.toBeNull();
});

test("Douyin, whose player cannot jump, opens on the kept audio until the person chooses otherwise", async () => {
  const DOUYIN = video("douyin", "https://www.douyin.com/video/7300000000000000000");
  const player = await openPlayer(kept(DOUYIN));
  expect(audioOf(player)).not.toBeNull();
  expect(frameOf(player)).toBeNull();
  expect(await player.seek(95_000)).toBe("done");

  // The other platforms' players can jump: they stay first.
  expect(frameOf(await openPlayer(kept(BILI)))).not.toBeNull();
  // Without kept audio there is only Douyin's own player.
  expect(frameOf(await openPlayer(DOUYIN))).not.toBeNull();

  await player.press(TO_EMBED);
  expect(frameOf(player)).not.toBeNull();
  expect(frameOf(await openPlayer(kept(DOUYIN)))).not.toBeNull();
});

// ---------------------------------------------------------------- the offer at the first B 站 jump

const OFFER = "改用音频，跳转不用重新加载";
const offered = (player: { text: () => string }) => player.text().includes(OFFER);

test("the first jump in the B 站 player offers the audio, which then plays on from that moment", async () => {
  const player = await openPlayer(kept(BILI));
  // Not before a jump: the player has not been in the way yet.
  expect(offered(player)).toBe(false);
  await player.seek(248_000);
  expect(offered(player)).toBe(true);

  await player.press(OFFER);
  expect(frameOf(player)).toBeNull();
  expect(audioOf(player)?.currentTime).toBe(248);
  expect(audioOf(player)?.plays).toBe(1);
  expect(offered(player)).toBe(false);
  // The default player is not changed for anyone else; this person chose, and it is remembered.
  expect(audioOf(await openPlayer(kept(BILI)))).not.toBeNull();
});

test("an offer turned down is not made again, on this video or the next", async () => {
  const player = await openPlayer(kept(BILI));
  await player.seek(248_000);
  await player.press("不用了");
  expect(offered(player)).toBe(false);
  expect(frameOf(player)).not.toBeNull();
  await player.seek(300_000);
  expect(offered(player)).toBe(false);

  const next = await openPlayer(kept(BILI));
  await next.seek(95_000);
  expect(offered(next)).toBe(false);
});

test("the audio is offered only where there is some, and only for the player that reloads", async () => {
  // No audio kept: nothing to offer.
  const bare = await openPlayer(BILI);
  await bare.seek(248_000);
  expect(offered(bare)).toBe(false);
  // YouTube's player jumps in place.
  const youtube = await openPlayer(kept(YOUTUBE));
  expect(youtube.text()).toContain(TO_AUDIO);
  await youtube.seek(248_000);
  expect(offered(youtube)).toBe(false);
});
