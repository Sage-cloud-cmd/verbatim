import type { ImportRequest } from "@verbatim/contract";
import { MEDIA_SOURCE, type MediaEnvelope } from "../capture/hook";
import { isDouyinAudioUrl, type MediaCapture, trustedCapture } from "../capture/media";
import type { VideoPage } from "../capture/pages";
import type { Result } from "../lib/api";

/** The hook answers a question on the spot; silence this long means there is no hook. */
const HOOK_ANSWER_MS = 500;
/**
 * How long a page that has not loaded the video's details yet is given to do so; after that its
 * link is handed over instead.
 */
const WAIT_MS = 3_000;

/** What the page has to offer for a video's audio. */
export type RelayOutcome =
  | { kind: "found"; capture: MediaCapture }
  /** The page's details for the video name no separate audio. */
  | { kind: "unusable" }
  /** The only address the page has was already turned down by the server. */
  | { kind: "spent" }
  /** The page has not loaded the video's details. */
  | { kind: "unseen" }
  /** Nothing in the page answers: it was opened before the extension was installed or updated. */
  | { kind: "nohook" };

export type RelayIo = {
  post: (envelope: MediaEnvelope) => void;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const pageIo: RelayIo = {
  post: (envelope) => window.postMessage(envelope, location.origin),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Isolated-world end of the Douyin capture: receives what the main-world hook saw, checks
 * it again (the page can post anything), and says on request what there is for the current video.
 * Signed addresses live here in memory only, for as long as the page does.
 */
export function createMediaRelay(platform: "douyin", io: RelayIo = pageIo) {
  /** The latest capture per video, as posted: checked whenever it is used. */
  const seen = new Map<string, unknown>();
  /** Addresses handed to an import, per video. */
  const offered = new Map<string, Set<string>>();
  /** Addresses the server turned down, or that went into a transcription that failed. */
  const dead = new Set<string>();
  const waiters = new Set<(videoId: string, what: "capture" | "unusable" | "waiting") => void>();

  const read = (videoId: string) => trustedCapture(seen.get(videoId), videoId, isDouyinAudioUrl);

  /** What the hook posted. The page can post the same, so nothing here is trusted as it comes. */
  function receive(data: unknown): void {
    const envelope = data as Partial<MediaEnvelope> | null;
    if (envelope?.source !== MEDIA_SOURCE || envelope.platform !== platform) return;
    if (envelope.type === "capture") {
      const videoId = (envelope.capture as { videoId?: unknown } | undefined)?.videoId;
      if (typeof videoId !== "string" || videoId.length > 100) return;
      seen.set(videoId, envelope.capture);
      if (seen.size > 20) seen.delete(seen.keys().next().value as string);
      for (const heard of [...waiters]) heard(videoId, "capture");
    } else if (envelope.type === "none") {
      if (typeof envelope.videoId !== "string" || envelope.videoId.length > 100) return;
      const what = envelope.seen === true ? "unusable" : "waiting";
      for (const heard of [...waiters]) heard(envelope.videoId, what);
    }
  }

  /**
   * The addresses already handed out for this video are not to be used again: the server called
   * one unusable (expired, typically), or the transcription they went into failed.
   */
  function refuse(videoId: string): void {
    for (const url of offered.get(videoId) ?? []) dead.add(url);
    offered.delete(videoId);
    while (dead.size > 50) dead.delete(dead.values().next().value as string);
  }

  /**
   * What the page has for `videoId`: at once when the hook knows, after a short wait when the
   * page is still loading. `fresh` rules out the addresses offered before.
   */
  function captureFor(videoId: string, fresh = false): Promise<RelayOutcome> {
    if (fresh) refuse(videoId);
    const usable = (): RelayOutcome | null => {
      const capture = read(videoId);
      if (!capture) return null;
      if (dead.has(capture.mediaUrl)) return { kind: "spent" };
      const given = offered.get(videoId) ?? new Set<string>();
      offered.set(videoId, given.add(capture.mediaUrl));
      if (offered.size > 20) offered.delete(offered.keys().next().value as string);
      return { kind: "found", capture };
    };
    const known = usable();
    if (known?.kind === "found") return Promise.resolve(known);
    return new Promise((resolve) => {
      let hook = false;
      const finish = (outcome: RelayOutcome) => {
        io.clearTimeout(silence);
        io.clearTimeout(patience);
        waiters.delete(heard);
        resolve(outcome);
      };
      const heard = (id: string, what: "capture" | "unusable" | "waiting") => {
        if (id !== videoId) return;
        hook = true;
        if (what === "unusable") finish({ kind: "unusable" });
        else if (what === "capture") {
          // The hook's latest: the same spent address again, or a new one.
          const outcome = usable();
          if (outcome) finish(outcome);
        }
        // "waiting": the hook is there, and the page may still load the details.
      };
      const silence = io.setTimeout(() => {
        if (!hook) finish({ kind: "nohook" });
      }, HOOK_ANSWER_MS);
      const patience = io.setTimeout(
        () => finish({ kind: known?.kind === "spent" ? "spent" : "unseen" }),
        WAIT_MS,
      );
      waiters.add(heard);
      io.post({ source: MEDIA_SOURCE, type: "request", platform, videoId });
    });
  }

  return {
    receive,
    refuse,
    captureFor,
  };
}

/** Listens to the page's messages for the relay; the hook's come from the same window. */
export function listenToPage(relay: { receive: (data: unknown) => void }): void {
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    relay.receive(event.data);
  });
}

/**
 * The import a Douyin page can offer, from what its relay found: the audio address when there is
 * one, otherwise its link — public videos the server fetches by itself.
 */
export function mediaImport(
  page: Extract<VideoPage, { platform: "douyin" }>,
  outcome: RelayOutcome,
  cover: string | undefined,
): Result<ImportRequest> {
  if (outcome.kind === "found") {
    const { capture } = outcome;
    return {
      ok: true,
      value: {
        kind: "media",
        pageUrl: page.pageUrl,
        title: capture.title,
        ...(capture.durationMs === undefined ? {} : { durationMs: capture.durationMs }),
        mediaUrl: capture.mediaUrl,
        ...(cover === undefined ? {} : { coverUrl: cover }),
      },
    };
  }
  return { ok: true, value: { kind: "link", pageUrl: page.pageUrl } };
}
