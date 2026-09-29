import type { ImportRequest, SegmentInput } from "@verbatim/contract";
import { recognizePage, type VideoPage } from "../capture/pages";
import { cleanTitle, finishSegments, positiveMs, type RawCue } from "../capture/segments";
import {
  type CaptionTrack,
  captionJson3Url,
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

function panelCues(): RawCue[] {
  const rows = document.querySelectorAll(
    "ytd-transcript-segment-renderer, transcript-segment-view-model",
  );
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

/** Last resort: the transcript panel YouTube shows on the page itself. */
async function readTranscriptPanel(): Promise<SegmentInput[]> {
  const opener = [...document.querySelectorAll("button, tp-yt-paper-item")].find((node) =>
    /显示文字记录|show transcript/i.test(node.getAttribute("aria-label") ?? node.textContent ?? ""),
  );
  if (opener instanceof HTMLElement) opener.click();
  for (let attempt = 0; attempt < 12; attempt++) {
    if (panelCues().length > 0) break;
    await sleep(250);
  }
  const container = document.querySelector(
    "ytd-transcript-segment-list-renderer #segments-container, ytd-transcript-renderer #segments-container",
  );
  const all = new Map<string, RawCue>();
  for (let scroll = 0; scroll < 20; scroll++) {
    for (const cue of panelCues()) all.set(`${cue.startMs}:${cue.text}`, cue);
    if (!container) break;
    const before = container.scrollTop;
    container.scrollTop = container.scrollHeight;
    await sleep(100);
    if (container.scrollTop === before) break;
  }
  return finishSegments([...all.values()]);
}

/**
 * YouTube captions for the video on the page: the live player's tracks (read by the background in
 * the main world), else a freshly fetched watch page's, else the on-page transcript panel.
 */
export async function captureYoutube(
  page: Extract<VideoPage, { platform: "youtube" }>,
  player: YoutubePlayer | null | undefined,
): Promise<Result<ImportRequest>> {
  let tracks = player?.tracks ?? [];
  let title = player?.title || document.title.replace(/\s*-\s*YouTube$/i, "");
  let lengthSeconds = player?.lengthSeconds ?? 0;
  if (tracks.length === 0) {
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
      // Fall through to the transcript panel.
    }
  }
  const captions = (await fetchCaptions(tracks)) ?? {
    segments: await readTranscriptPanel(),
    language: null,
  };
  if (recognizePage(location.href)?.pageUrl !== page.pageUrl) {
    return { ok: false, message: "页面已经换到别的视频了，请在这个视频上再点一次。" };
  }
  if (captions.segments.length === 0) {
    return { ok: false, message: "这个视频没有能读取的字幕。YouTube 视频目前只能通过字幕导入。" };
  }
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
