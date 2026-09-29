import { z } from "zod";
import { Milliseconds, Title } from "./common";
import { SegmentInput, VideoSummary } from "./library";

/**
 * What the browser extension hands over from a page the person is viewing.
 * The server derives platform and dedupe key from `pageUrl` itself; it never trusts a
 * client-declared platform.
 *
 * `media` (douyin, xiaoe): a short-lived signed audio URL. The server downloads it inside the
 * request and forgets it: the URL is never stored, logged or echoed back.
 * `subtitles` (youtube, bilibili): captions the extension read with the viewer's own session.
 * `link` (bilibili without subtitles): nothing captured; the server fetches the page's audio itself.
 */
export const ImportRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("link"), pageUrl: z.url() }),
  z.object({
    kind: z.literal("media"),
    pageUrl: z.url(),
    title: Title,
    durationMs: Milliseconds.optional(),
    mediaUrl: z.url().max(12_000),
  }),
  z.object({
    kind: z.literal("subtitles"),
    pageUrl: z.url(),
    title: Title,
    durationMs: Milliseconds.optional(),
    language: z.string().min(2).max(20).nullable(),
    segments: z.array(SegmentInput).min(1).max(20_000),
  }),
]);
export type ImportRequest = z.infer<typeof ImportRequest>;

/** The extension asks whether the page it is on is already in the library. */
export const LookupQuery = z.object({ pageUrl: z.url() });
export const LookupResponse = z.object({ video: VideoSummary.nullable() });
