import type { ImportRequest, SegmentInput } from "@verbatim/contract";
import { recognizePage, type VideoPage } from "../capture/pages";
import { cleanTitle, finishSegments, positiveMs, type RawCue } from "../capture/segments";
import {
  type CaptionTrack,
  captionJson3Url,
  captionProblem,
  cuesFitVideo,
  json3ToSegments,
  parseClock,
  rankCaptionTracks,
  tracksFromWatchHtml,
} from "../capture/youtube";
import type { Result } from "../lib/api";
import type { YoutubePlayer } from "../lib/messages";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Caption requests go to the page's own origin so the viewer's session applies without CORS. */
function sameOriginCaptionUrl(baseUrl: string): string | null {
  const url = captionJson3Url(baseUrl);
  if (!url) return null;
  const parsed = new URL(url);
  parsed.host = location.host;
  return parsed.toString();
}

async function fetchCaptions(tracks: readonly CaptionTrack[]) {
  for (const track of rankCaptionTracks(tracks, navigator.languages)) {
    const url = sameOriginCaptionUrl(track.baseUrl);
    if (!url) continue;
    try {
      const response = await fetch(url, { credentials: "include" });
      if (!response.ok) continue;
      const segments = json3ToSegments(await response.json());
      if (segments.length > 0) return { segments, language: track.languageCode || null };
    } catch {
      // Try the next track.
    }
  }
  return null;
}

const ROWS = "ytd-transcript-segment-renderer, transcript-segment-view-model";
const LIST =
  "ytd-transcript-segment-list-renderer #segments-container, ytd-transcript-renderer #segments-container";

/** Rows of YouTube's transcript panel that are on screen: a closed panel may keep stale ones. */
function shownRows(): Element[] {
  return [...document.querySelectorAll(ROWS)].filter((row) => row.getClientRects().length > 0);
}

function rowCues(rows: readonly Element[]): RawCue[] {
  const cues: RawCue[] = [];
  for (const row of rows) {
    const time = row.querySelector(
      ".segment-timestamp, .ytwTranscriptSegmentViewModelTimestamp, button",
    );
    const text = row.querySelector(".segment-text, yt-formatted-string, span[role='text']");
    const startMs = parseClock(time?.textContent ?? "");
    if (startMs !== null && text?.textContent) cues.push({ startMs, text: text.textContent });
  }
  return cues;
}

/** The video the watch page says it is showing, when it says. */
function watchedVideo(): string | null {
  return document.querySelector("ytd-watch-flexy")?.getAttribute("video-id") ?? null;
}

/**
 * Last resort: the transcript panel YouTube shows on the page itself. Its rows name no video, so
 * they are taken only while the page — its address and its own record of what it plays — is on
 * this video before and after reading, and only if they fit inside the video's length. A panel the
 * person had closed is closed again; one they were reading goes back to where it was scrolled.
 */
async function readTranscriptPanel(
  videoId: string,
  lengthSeconds: number,
): Promise<SegmentInput[]> {
  const onThisVideo = () => {
    const page = recognizePage(location.href);
    const watched = watchedVideo();
    return (
      page?.platform === "youtube" &&
      page.videoId === videoId &&
      (watched === null || watched === videoId)
    );
  };
  if (!onThisVideo()) return [];
  const wasOpen = shownRows().length > 0;
  if (!wasOpen) {
    const opener = [...document.querySelectorAll("button, tp-yt-paper-item")].find((node) =>
      /显示文字记录|显示转写文稿|show transcript/i.test(
        node.getAttribute("aria-label") ?? node.textContent ?? "",
      ),
    );
    // No way to open it: nothing to wait for.
    if (!(opener instanceof HTMLElement)) return [];
    opener.click();
    for (let attempt = 0; attempt < 12 && shownRows().length === 0; attempt++) await sleep(250);
  }
  const first = shownRows()[0];
  const container = document.querySelector(LIST);
  const scrolledTo = container?.scrollTop ?? 0;
  const all = new Map<string, RawCue>();
  for (let scroll = 0; scroll < 20; scroll++) {
    for (const cue of rowCues(shownRows())) all.set(`${cue.startMs}:${cue.text}`, cue);
    if (!container) break;
    const before = container.scrollTop;
    container.scrollTop = container.scrollHeight;
    await sleep(100);
    if (container.scrollTop === before) break;
  }
  // Leave the page as it was found.
  if (container) container.scrollTop = scrolledTo;
  if (!wasOpen) {
    const panel = first?.closest(
      "ytd-engagement-panel-section-list-renderer, ytd-transcript-renderer",
    );
    const close = panel?.querySelector(
      "#visibility-button button, button[aria-label*='关闭'], button[aria-label*='Close' i]",
    );
    if (close instanceof HTMLElement) close.click();
  }
  const cues = [...all.values()];
  if (!onThisVideo() || !cuesFitVideo(cues, lengthSeconds)) return [];
  return finishSegments(cues);
}

/**
 * YouTube captions for the video on the page: the live player's tracks (read by the background in
 * the main world), else a freshly fetched watch page's; their text from YouTube's caption
 * endpoint, else from the on-page transcript panel. When there is nothing to hand over, the
 * reason says which of these came up empty.
 */
export async function captureYoutube(
  page: Extract<VideoPage, { platform: "youtube" }>,
  player: YoutubePlayer | null | undefined,
): Promise<Result<ImportRequest>> {
  const moved = () => recognizePage(location.href)?.pageUrl !== page.pageUrl;
  const elsewhere = {
    ok: false as const,
    message: "页面已经换到别的视频了，请在这个视频上再点一次。",
  };
  /** The video's caption tracks; null while nobody could say what they are. */
  let tracks: CaptionTrack[] | null = player ? player.tracks : null;
  let title = player?.title || document.title.replace(/\s*-\s*YouTube$/i, "");
  let lengthSeconds = player?.lengthSeconds ?? 0;
  if (tracks === null) {
    try {
      const response = await fetch(`${location.origin}/watch?v=${page.videoId}`, {
        credentials: "include",
      });
      const parsed = response.ok ? tracksFromWatchHtml(await response.text(), page.videoId) : null;
      if (parsed) {
        tracks = parsed.tracks;
        title = parsed.title || title;
        lengthSeconds = parsed.lengthSeconds || lengthSeconds;
      }
    } catch {
      // The transcript panel may still have it.
    }
    if (moved()) return elsewhere;
  }
  // A video without caption tracks has no transcript panel either: nothing more to try.
  if (tracks !== null && tracks.length === 0) return { ok: false, message: captionProblem(tracks) };
  const captions = (tracks && (await fetchCaptions(tracks))) ?? {
    segments: await readTranscriptPanel(page.videoId, lengthSeconds),
    language: null,
  };
  if (moved()) return elsewhere;
  if (captions.segments.length === 0) return { ok: false, message: captionProblem(tracks) };
  const durationMs = positiveMs(lengthSeconds, 1000);
  const language =
    captions.language && captions.language.length >= 2 ? captions.language.slice(0, 20) : null;
  return {
    ok: true,
    value: {
      kind: "subtitles",
      pageUrl: page.pageUrl,
      title: cleanTitle(title, "YouTube 视频"),
      ...(durationMs === undefined ? {} : { durationMs }),
      language,
      segments: captions.segments,
    },
  };
}
