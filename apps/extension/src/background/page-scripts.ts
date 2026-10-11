// Functions the background injects into a tab's main world with `scripting.executeScript`.
// Chrome serializes each one on its own, so none may reference anything outside its body.
// They run with the viewer's own session on that site and hand back only a few typed fields.

type BilibiliExpected = { bvid: string | null; aid: number | null; p: number };
type BilibiliParams = { aid?: number; cid?: number; url?: string };

/** One step of reading Bilibili subtitles: `view` → `player` → `subtitle`. */
export async function bilibiliPageStep(
  step: "view" | "player" | "subtitle",
  expected: BilibiliExpected,
  params: BilibiliParams,
): Promise<unknown> {
  type Json = Record<string, unknown> | null;
  try {
    const page = new URL(location.href);
    const match = /^\/video\/(?:(BV[0-9A-Za-z]{10})|av(\d{1,15}))\/?$/i.exec(page.pathname);
    // A playlist page (watch later, favourites) names its video in the query instead.
    const listed = /^\/(?:list|festival)\//.test(page.pathname)
      ? (page.searchParams.get("bvid") ?? "")
      : "";
    const bvid = (match?.[1] ?? listed).toLowerCase();
    const sameVideo =
      (expected.bvid !== null
        ? bvid !== "" && bvid === expected.bvid.toLowerCase()
        : match !== null && Number(match[2]) === expected.aid) &&
      Number(page.searchParams.get("p") ?? "1") === expected.p;
    if (!sameVideo) return null;

    const read = async (url: string, api: boolean): Promise<Json> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        // API calls need the viewer's login; the signed subtitle file does not, and sending
        // cookies to the CDN breaks its CORS answer.
        const response = await fetch(
          url,
          api
            ? { credentials: "include", signal: controller.signal, redirect: "error" }
            : { credentials: "omit", signal: controller.signal },
        );
        if (!response.ok) return null;
        const text = await response.text();
        if (text.length > 8_000_000) return null;
        const json = JSON.parse(text) as Json;
        if (!api) return json;
        return json && json.code === 0 && json.data && typeof json.data === "object"
          ? (json.data as Json)
          : null;
      } finally {
        clearTimeout(timer);
      }
    };

    if (step === "view") {
      const id = expected.bvid !== null ? `bvid=${expected.bvid}` : `aid=${expected.aid}`;
      const data = await read(`https://api.bilibili.com/x/web-interface/view?${id}`, true);
      if (!data) return null;
      const pages = Array.isArray(data.pages) ? data.pages.slice(0, 10_000) : [];
      return {
        aid: data.aid,
        title: data.title,
        duration: data.duration,
        pic: typeof data.pic === "string" ? data.pic.slice(0, 4_000) : undefined,
        pages: pages.map((p: { cid?: unknown; duration?: unknown; part?: unknown }) => ({
          cid: p?.cid,
          duration: p?.duration,
          part: p?.part,
        })),
      };
    }
    if (step === "player") {
      const query = `aid=${params.aid}&cid=${params.cid}`;
      let data: Json = null;
      try {
        data = await read(`https://api.bilibili.com/x/player/wbi/v2?${query}`, true);
      } catch {
        // The older endpoint below still answers without WBI.
      }
      data ??= await read(`https://api.bilibili.com/x/player/v2?${query}`, true);
      const subtitle = data?.subtitle as { subtitles?: unknown } | undefined;
      return {
        subtitles: Array.isArray(subtitle?.subtitles) ? subtitle.subtitles.slice(0, 100) : [],
      };
    }
    if (step === "subtitle" && params.url) {
      const data = await read(params.url, false);
      return { body: data?.body ?? null };
    }
  } catch {
    // Never let an error carry a signed subtitle address out of the page.
  }
  return null;
}

/**
 * The live YouTube player's caption tracks. `ytInitialPlayerResponse` goes stale when YouTube
 * navigates between videos without reloading, so the player object is asked first and both are
 * accepted only for the video the tab shows.
 */
export function readYoutubePlayer(videoId: string): unknown {
  type Response = {
    captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: unknown } };
    videoDetails?: { videoId?: unknown; title?: unknown; lengthSeconds?: unknown };
  };
  const pick = (value: unknown): Response | null => {
    const response = value as Response | null;
    return response?.videoDetails?.videoId === videoId ? response : null;
  };
  let response: Response | null = null;
  // The watch page's player, then the one a short plays in.
  for (const id of ["movie_player", "shorts-player"]) {
    try {
      const player = document.getElementById(id) as unknown as {
        getPlayerResponse?: () => unknown;
      } | null;
      response ??= pick(player?.getPlayerResponse?.());
    } catch {
      // Not a player, or not ready: the next source may know.
    }
  }
  response ??= pick(
    (window as unknown as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse,
  );
  if (!response) return null;
  const tracks = response.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  return {
    tracks: Array.isArray(tracks)
      ? tracks
          .slice(0, 100)
          .map((t: { baseUrl?: unknown; languageCode?: unknown; kind?: unknown }) => ({
            baseUrl: String(t?.baseUrl ?? ""),
            languageCode: String(t?.languageCode ?? ""),
            kind: String(t?.kind ?? ""),
          }))
      : [],
    title: String(response.videoDetails?.title ?? ""),
    lengthSeconds: Number(response.videoDetails?.lengthSeconds) || 0,
  };
}
