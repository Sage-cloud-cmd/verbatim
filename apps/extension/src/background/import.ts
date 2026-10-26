import { type CreateVideoResponse, ImportRequest, type Segment } from "@verbatim/contract";
import { normalizeSegments } from "@verbatim/core";
import type { VideoPage } from "../capture/pages";
import type { Result } from "../lib/api";
import type { Imported, ImportStage } from "../lib/messages";
import { xiaoeMediaFits } from "./course-gate";

export type ImportDeps = {
  /** What the tab has to offer the server; `fresh` rules out an audio address it offered before. */
  capture: (fresh: boolean) => Promise<Result<ImportRequest>>;
  submit: (request: ImportRequest) => Promise<Result<CreateVideoResponse>>;
  /** The server turned the page's audio address down: the page must not offer it again. */
  refused: () => void;
  stage: (stage: ImportStage) => void;
};

/**
 * The transcript as the server stores a captions import (`normalizeSegments`, numbered in order),
 * so the panel can show it at once instead of downloading what was just uploaded.
 */
function storedSegments(request: Extract<ImportRequest, { kind: "subtitles" }>): Segment[] {
  return normalizeSegments(request.segments).map((segment, index) => ({
    index,
    startMs: Math.round(segment.startMs),
    endMs: Math.round(segment.endMs),
    text: segment.text,
    ...(segment.speaker === undefined ? {} : { speaker: segment.speaker }),
  }));
}

/**
 * Hands one page over: read what the page offers, send it, and report each step as it starts. The
 * answer says the video exists, not that its audio has arrived: for Douyin and 小鹅通 the server
 * downloads after answering. A signed audio address the server calls unusable (expired,
 * typically) is never offered again; for Douyin, whose public videos the server can fetch by
 * itself, the link is sent in its place.
 */
export async function runImport(
  page: VideoPage,
  fresh: boolean,
  deps: ImportDeps,
): Promise<Imported> {
  deps.stage("reading");
  const captured = await deps.capture(fresh);
  if (!captured.ok) return captured;
  const parsed = ImportRequest.safeParse(captured.value);
  // A 小鹅通 lesson goes over only as its own kind of signed addresses: a video lesson's MP3, a
  // live lesson's replay playlists.
  if (
    !parsed.success ||
    parsed.data.pageUrl !== page.pageUrl ||
    (page.platform === "xiaoe" && !xiaoeMediaFits(parsed.data))
  ) {
    return { ok: false, message: "页面内容不完整，请刷新页面再试。" };
  }
  const request = parsed.data;
  deps.stage("sent");
  let sent = request.kind;
  let result = await deps.submit(request);
  // Only a server from before imports were answered at once judges the address in this request;
  // the current one answers with the video in `fetching` and reports a bad address as the
  // video's failure, which the panel deals with.
  if (!result.ok && request.kind === "media" && result.code === "unsupported_source") {
    deps.refused();
    if (page.platform === "douyin") {
      sent = "link";
      result = await deps.submit({ kind: "link", pageUrl: page.pageUrl });
    }
  }
  if (!result.ok) return result;
  const { video, reused } = result.value;
  // Only when the server says it stored exactly this (a new video, ready, at a known revision).
  if (
    request.kind === "subtitles" &&
    !reused &&
    video.transcript.state === "ready" &&
    typeof video.transcriptRevision === "number"
  ) {
    return { ok: true, value: { video, reused, sent, segments: storedSegments(request) } };
  }
  return { ok: true, value: { video, reused, sent } };
}
