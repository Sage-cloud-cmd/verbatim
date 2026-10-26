import { z } from "zod";
import { Milliseconds, Title } from "./common";
import { SegmentInput, VideoSummary } from "./library";

/**
 * What the browser extension hands over from a page the person is viewing.
 * The server derives platform and dedupe key from `pageUrl` itself; it never trusts a
 * client-declared platform.
 *
 * `media` (douyin, xiaoe): a short-lived signed audio URL; for a 小鹅通直播回放, `pageUrl` is core's
 * `xiaoeLiveUrl` and `mediaUrl` the replay's HLS playlist (core's `isXiaoeReplayPlaylist`), from
 * which the server reads the segments and keeps only the sound. The request is answered at once, with
 * the video in `fetching`; the server downloads the audio afterwards and forgets the URL, which is
 * never stored, logged or echoed back. A download that fails shows as the video's failed
 * transcript (`source_unavailable` when the URL has expired), and importing the page again
 * fetches it anew.
 * `subtitles` (youtube, bilibili): captions the extension read with the viewer's own session.
 * `link` (bilibili without subtitles; 学丞 lessons): nothing captured; the server fetches the
 * audio itself. `title` and `durationMs` are what the page shows: the video starts with them, and
 * a title the platform itself reports when the audio is fetched replaces it. 学丞 reports none, so
 * a lesson keeps the name the extension read from the course catalogue. For 学丞, `pageUrl` is the
 * lesson's video address (`https://img.ixuecheng.cn/upload/videos/…mp4`): a stable, unsigned
 * address the course page hands its signed-in viewer, which the server stores and downloads in
 * the background like any public media link.
 */
/**
 * The page's own cover image (`og:image`, or the video's poster) as the extension finds it. The
 * server downloads it once, through the same public-address checks as any download, and keeps a
 * re-encoded copy; the link itself is never shown.
 */
export const PageCover = z.url().max(4_000);

/**
 * The course a lesson was handed over from (学丞, 小鹅通), for the library to keep its lessons
 * together and in order. `key` names it stably for the person: `xiaoe:<appId>:<courseId>` or
 * `xuecheng:<bookId>:<courseId>`, its platform the lesson's own; `index` is the lesson's 1-based
 * place in the course; `total` how many lessons the course has. A Bilibili video's parts are
 * grouped by the server itself.
 */
export const SeriesInput = z.object({
  key: z.string().regex(/^(?:xiaoe|xuecheng):[0-9A-Za-z_.-]{1,80}:[0-9A-Za-z_.-]{1,80}$/),
  title: Title,
  index: z.number().int().positive().max(10_000),
  total: z.number().int().positive().max(10_000).optional(),
  url: z.url().max(2_000).optional(),
});
export type SeriesInput = z.infer<typeof SeriesInput>;

export const ImportRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("link"),
    pageUrl: z.url(),
    title: Title.optional(),
    durationMs: Milliseconds.optional(),
    series: SeriesInput.optional(),
  }),
  z.object({
    kind: z.literal("media"),
    pageUrl: z.url(),
    title: Title,
    durationMs: Milliseconds.optional(),
    mediaUrl: z.url().max(12_000),
    /**
     * 小鹅通直播回放 only: the same replay on the page's other lines, in the order to try them
     * when `mediaUrl` cannot be downloaded. Short-lived and signed like `mediaUrl`, and kept the
     * same way: only inside the download.
     */
    backupMediaUrls: z.array(z.url().max(12_000)).max(2).optional(),
    coverUrl: PageCover.optional(),
    series: SeriesInput.optional(),
  }),
  z.object({
    kind: z.literal("subtitles"),
    pageUrl: z.url(),
    title: Title,
    durationMs: Milliseconds.optional(),
    language: z.string().min(2).max(20).nullable(),
    segments: z.array(SegmentInput).min(1).max(20_000),
    coverUrl: PageCover.optional(),
  }),
]);
export type ImportRequest = z.infer<typeof ImportRequest>;

/** The extension asks whether the page it is on is already in the library. */
export const LookupQuery = z.object({ pageUrl: z.url() });
export const LookupResponse = z.object({ video: VideoSummary.nullable() });

// ---------------------------------------------------------------- a Bilibili video's parts

/** Any address of a Bilibili video (`/video/BV…`, with or without `?p=`); share text is not. */
export const BilibiliPartsQuery = z.object({ pageUrl: z.url().max(2000) });
export type BilibiliPartsQuery = z.infer<typeof BilibiliPartsQuery>;

/** One part (分 P) of a Bilibili video, and the person's video for it, if they have one. */
export const BilibiliPart = z.object({
  /** 1-based, as in `?p=`. */
  p: z.number().int().positive(),
  /** What the library calls it: core's `partTitle` (`分 P 名 #系列标签`). */
  title: Title,
  durationMs: Milliseconds.nullable(),
  /** The part's canonical address, the one its video is known by. */
  pageUrl: z.url(),
  video: VideoSummary.nullable(),
});
export type BilibiliPart = z.infer<typeof BilibiliPart>;

/**
 * A Bilibili video's parts, in order, read from Bilibili by the server (no one's login). A video
 * of one part lists that one. `tag` is the category its parts share (core's `seriesTag`), without
 * its `#`: the library's category for it is `#` + `tag`.
 */
export const BilibiliParts = z.object({
  title: Title,
  tag: z.string().nullable(),
  parts: z.array(BilibiliPart).min(1).max(1000),
});
export type BilibiliParts = z.infer<typeof BilibiliParts>;

/**
 * Every part handed to the server to fetch and transcribe, as `link` imports are: a part already
 * in the library is left as it is unless its transcript failed, which is queued again; the rest
 * are added in order, until the person's queue is full (`limitReached`: asking again later goes
 * on from there). `parts` is the list after.
 */
export const BilibiliPartsImport = BilibiliParts.extend({
  /** Added, or queued again after a failure, by this request. */
  queued: z.number().int().nonnegative(),
  /** Already in the library and not failed: left alone. */
  existing: z.number().int().nonnegative(),
  limitReached: z.boolean(),
});
export type BilibiliPartsImport = z.infer<typeof BilibiliPartsImport>;
