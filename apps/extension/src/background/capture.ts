import type { ImportRequest } from "@verbatim/contract";
import { browser } from "wxt/browser";
import {
  bilibiliBodyToSegments,
  bilibiliDurationMs,
  bilibiliLink,
  bilibiliTitle,
  chooseSubtitleTrack,
  resolveCid,
  subtitleLanguage,
  subtitleUrl,
} from "../capture/bilibili";
import { recognizePage, type VideoPage } from "../capture/pages";
import { sanitizeTracks } from "../capture/youtube";
import { httpsAddress } from "../content/cover";
import type { Result } from "../lib/api";
import type { CaptureResponse, ContentRequest, YoutubePlayer } from "../lib/messages";
import { bilibiliPageStep, readYoutubePlayer } from "./page-scripts";
import { sendToTab } from "./tabs";

const BILIBILI_DEADLINE_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Bilibili subtitles, read in the tab's main world with the viewer's own session: `view` for the
 * part's cid, `x/player/wbi/v2` (then `x/player/v2`) for the tracks, then the subtitle file. The
 * whole thing has 15 seconds; with no usable subtitles the server fetches the audio itself.
 */
async function captureBilibili(
  tabId: number,
  page: Extract<VideoPage, { platform: "bilibili" }>,
): Promise<ImportRequest> {
  const deadline = Date.now() + BILIBILI_DEADLINE_MS;
  const expected = { bvid: page.bvid, aid: page.aid, p: page.p };
  const step = async (
    name: "view" | "player" | "subtitle",
    params: { aid?: number; cid?: number; url?: string } = {},
  ): Promise<Record<string, unknown> | null> => {
    // The tab may navigate while a request is in flight; recheck before every step.
    const tab = await browser.tabs.get(tabId);
    const remaining = deadline - Date.now();
    if (recognizePage(tab.url)?.pageUrl !== page.pageUrl || remaining <= 0) return null;
    const results = await withTimeout(
      browser.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        func: bilibiliPageStep,
        args: [name, expected, params],
      }),
      remaining,
      [],
    );
    const value = results.length === 1 ? results[0]?.result : null;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  };

  let link: ImportRequest = bilibiliLink(page.pageUrl, null, page.p);
  // A bangumi page: the server fetches it, and tells apart what it cannot (members only, region).
  if (page.bvid === null && page.aid === null) return link;
  try {
    const view = await step("view");
    const aid = view?.aid;
    if (!view || typeof aid !== "number" || !Number.isSafeInteger(aid) || aid <= 0) return link;
    // Whatever goes over from here on, link or captions, carries the title and length just read.
    link = bilibiliLink(page.pageUrl, view, page.p);
    const cid = resolveCid(view.pages, page.p);
    if (!cid) return link;
    const player = await step("player", { aid, cid });
    const tracks = Array.isArray(player?.subtitles) ? [...player.subtitles] : [];
    for (let track = chooseSubtitleTrack(tracks); track; track = chooseSubtitleTrack(tracks)) {
      tracks.splice(tracks.indexOf(track), 1);
      const url = subtitleUrl(track.subtitle_url);
      if (!url) continue;
      const file = await step("subtitle", { url });
      const segments = bilibiliBodyToSegments(file?.body);
      if (segments.length === 0) continue;
      const durationMs = bilibiliDurationMs(view, page.p);
      const cover = httpsAddress(view.pic, page.pageUrl);
      return {
        kind: "subtitles",
        pageUrl: page.pageUrl,
        title: bilibiliTitle(view, page.p),
        ...(durationMs === undefined ? {} : { durationMs }),
        language: subtitleLanguage(track),
        segments,
        ...(cover === undefined ? {} : { coverUrl: cover }),
      };
    }
  } catch {
    // Anything unexpected: let the server fetch the audio instead.
  }
  return link;
}

/**
 * How many parts (分 P) the video on a Bilibili tab has, from the page's own video record (the same
 * `view` the captions start from); null when it cannot be read in time.
 */
export async function bilibiliPartCount(
  tabId: number,
  page: Extract<VideoPage, { platform: "bilibili" }>,
): Promise<number | null> {
  try {
    const results = await withTimeout(
      browser.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        func: bilibiliPageStep,
        args: ["view", { bvid: page.bvid, aid: page.aid, p: page.p }, {}],
      }),
      8_000,
      [],
    );
    const view = results.length === 1 ? (results[0]?.result as { pages?: unknown } | null) : null;
    const pages = view?.pages;
    return Array.isArray(pages) && pages.length > 0 ? pages.length : null;
  } catch {
    return null;
  }
}

async function youtubePlayer(tabId: number, videoId: string): Promise<YoutubePlayer | null> {
  try {
    const [result] = await browser.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: readYoutubePlayer,
      args: [videoId],
    });
    const value = result?.result as {
      tracks?: unknown;
      title?: unknown;
      lengthSeconds?: unknown;
    } | null;
    if (!value) return null;
    return {
      tracks: sanitizeTracks(value.tracks),
      title: typeof value.title === "string" ? value.title : "",
      lengthSeconds: Number(value.lengthSeconds) || 0,
    };
  } catch {
    return null;
  }
}

/**
 * What the tab has to offer the server, as a contract `ImportRequest`. `fresh` rules out a signed
 * audio address the page has offered before.
 */
export async function captureTab(
  tabId: number,
  page: VideoPage,
  fresh = false,
): Promise<Result<ImportRequest>> {
  if (page.platform === "bilibili") return { ok: true, value: await captureBilibili(tabId, page) };
  const message: ContentRequest = fresh ? { type: "capture", fresh } : { type: "capture" };
  if (page.platform === "youtube") message.youtube = await youtubePlayer(tabId, page.videoId);
  const response = await sendToTab<CaptureResponse>(tabId, message);
  return response ?? { ok: false, message: "页面还没准备好，请刷新再试。" };
}
