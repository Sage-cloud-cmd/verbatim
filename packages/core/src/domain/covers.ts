const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** Where a saved cover is served (see `CoverPath` in the contract); null while there is none. */
export function coverPath(videoId: string, savedAt: Date | null): string | null {
  return savedAt === null ? null : `/api/videos/${videoId}/cover?v=${savedAt.getTime()}`;
}

/** YouTube's thumbnail for the video id in a watch or youtu.be link; null for anything else. */
export function youtubeThumbnail(sourceUrl: string | null): string | null {
  if (sourceUrl === null) return null;
  try {
    const url = new URL(sourceUrl);
    const id =
      url.hostname === "youtu.be"
        ? url.pathname.slice(1)
        : /(^|\.)youtube\.com$/.test(url.hostname)
          ? url.searchParams.get("v")
          : null;
    return id && YOUTUBE_ID.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null;
  } catch {
    return null;
  }
}
