import { finishSegments, type RawCue } from "./segments";

/** The parts of a caption track the extension uses. Everything else from the page is dropped. */
export type CaptionTrack = { baseUrl: string; languageCode: string; asr: boolean };

/** Keeps only well-formed tracks from the page's untrusted `captionTracks` array. */
export function sanitizeTracks(value: unknown): CaptionTrack[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).flatMap((track) => {
    if (!track || typeof track !== "object" || typeof track.baseUrl !== "string") return [];
    return [
      {
        baseUrl: track.baseUrl,
        languageCode: typeof track.languageCode === "string" ? track.languageCode.slice(0, 20) : "",
        asr: track.kind === "asr",
      },
    ];
  });
}

/**
 * Order to try tracks in: human captions before auto-generated ones, then the browser's languages,
 * then Chinese, then the page's own order.
 */
export function rankCaptionTracks(tracks: readonly CaptionTrack[], locales: readonly string[]) {
  const wanted = [...new Set(locales.map((locale) => locale.toLowerCase()).filter(Boolean))];
  const matchesLocale = (code: string) =>
    wanted.some(
      (locale) => locale === code || locale.startsWith(`${code}-`) || code.startsWith(`${locale}-`),
    );
  const rank = (track: CaptionTrack, index: number) => {
    const code = track.languageCode.toLowerCase();
    return [track.asr ? 1 : 0, matchesLocale(code) ? 0 : 1, /^zh(?:-|$)/.test(code) ? 0 : 1, index];
  };
  return tracks
    .map((track, index) => ({ track, key: rank(track, index) }))
    .sort((a, b) => {
      for (let i = 0; i < a.key.length; i++) {
        const diff = (a.key[i] as number) - (b.key[i] as number);
        if (diff !== 0) return diff;
      }
      return 0;
    })
    .map(({ track }) => track);
}

/** Only YouTube's own caption endpoint, asked for the `json3` format. */
export function captionJson3Url(baseUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(baseUrl, "https://www.youtube.com");
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    !["www.youtube.com", "m.youtube.com", "youtube.com"].includes(url.hostname)
  ) {
    return null;
  }
  url.searchParams.set("fmt", "json3");
  return url.toString();
}

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X"
          ? Number.parseInt(name.slice(2), 16)
          : Number(name.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return entities[name.toLowerCase()] ?? whole;
  });
}

/** YouTube `fmt=json3` caption payload → contract segments. */
export function json3ToSegments(payload: unknown) {
  const events = (payload as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) return [];
  const cues: RawCue[] = [];
  for (const event of events) {
    if (!event || typeof event !== "object" || !Array.isArray(event.segs)) continue;
    const text = decodeEntities(
      event.segs
        .map((seg: { utf8?: unknown }) => (typeof seg?.utf8 === "string" ? seg.utf8 : ""))
        .join(""),
    );
    const startMs = Number(event.tStartMs ?? 0);
    const duration = Number(event.dDurationMs ?? 0);
    cues.push({ startMs, endMs: duration > 0 ? startMs + duration : null, text });
  }
  return finishSegments(cues);
}

/** Finds the `{…}` object starting at or after `position`, respecting strings and escapes. */
function readJsonObject(text: string, position: number): unknown {
  const start = text.indexOf("{", position);
  if (position < 0 || start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, index + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

type PlayerResponse = {
  captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: unknown } };
  videoDetails?: { videoId?: unknown; title?: unknown; lengthSeconds?: unknown };
};

/** Fallback when the live player is unavailable: the tracks in a freshly fetched watch page. */
export function tracksFromWatchHtml(html: string, videoId: string) {
  const player = readJsonObject(
    html,
    html.indexOf("ytInitialPlayerResponse"),
  ) as PlayerResponse | null;
  if (!player || player.videoDetails?.videoId !== videoId) return null;
  return {
    tracks: sanitizeTracks(player.captions?.playerCaptionsTracklistRenderer?.captionTracks),
    title: typeof player.videoDetails.title === "string" ? player.videoDetails.title : "",
    lengthSeconds: Number(player.videoDetails.lengthSeconds) || 0,
  };
}

/**
 * Why a YouTube video has no captions to hand over. `tracks` is the video's caption track list,
 * or null when it could not be read at all: an empty list is a video without captions, a list
 * whose tracks all came back refused or empty is YouTube keeping the text from the extension, and
 * each needs something else from the person.
 */
export function captionProblem(tracks: readonly CaptionTrack[] | null): string {
  if (tracks === null) {
    return "没读到这个视频的字幕信息：刷新页面后再点一次。";
  }
  if (tracks.length === 0) {
    return "这个视频没有字幕（自动生成的也没有）。YouTube 视频目前只能通过字幕导入。";
  }
  return "这个视频有字幕，但 YouTube 没有把内容交给扩展（请求被拒绝，或者回来是空的）。点开视频下方的「显示文字记录」，等文字出现后再点一次；还不行就刷新页面。";
}

/**
 * Whether rows read from YouTube's own transcript panel can be this video's: the panel may still
 * hold the previous video's text after the page moved on, and nothing in it names its video. A
 * transcript that runs past the end of the video is not this one's.
 */
export function cuesFitVideo(cues: readonly RawCue[], lengthSeconds: number): boolean {
  if (cues.length === 0) return false;
  if (!(lengthSeconds > 0)) return true;
  return cues.every((cue) => cue.startMs <= lengthSeconds * 1000 + 2_000);
}

/** `1:02:03` or `02:03` from the transcript panel → milliseconds. */
export function parseClock(value: string): number | null {
  const parts = value.trim().split(":");
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !/^\d{1,2}$/.test(part)))
    return null;
  return parts.reduce((total, part) => total * 60 + Number(part), 0) * 1000;
}
