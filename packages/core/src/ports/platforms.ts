import type {
  JobErrorCode,
  ModelList,
  Platform,
  ProviderKind,
  ProviderSlot,
  ProviderTestResult,
  SegmentInput,
} from "@verbatim/contract";

/** A decrypted provider key. Adapters receive it per call and never store or log it. */
export type Credentials = {
  provider: ProviderKind;
  baseUrl: string | null;
  model: string;
  apiKey: string;
};

/** A URL an adapter understands. `sourceKey` is stable per video (e.g. `bilibili:BV1xx:p2`) and drives dedupe. */
export type RecognizedSource = {
  platform: Exclude<Platform, "upload">;
  canonicalUrl: string;
  sourceKey: string;
};

/**
 * What the worker fetches audio from.
 * `source`: a platform the server can reach itself (bilibili audio, a public media URL).
 * `file`: bytes already on disk (a local upload, or audio the extension pointed at and the API
 * downloaded at import time through `downloadEphemeral`).
 */
export type MediaInput =
  | { kind: "source"; source: RecognizedSource }
  | { kind: "file"; path: string; filename: string };

export type FetchedMedia = {
  title: string | null;
  durationMs: number;
  /** Audio normalised for every recognizer, inside `workDir`. */
  audioPath: string;
  /** Platform subtitles, when the source already carries a usable transcript; ASR is then skipped. */
  subtitles: SegmentInput[] | null;
};

export type Progress = (percent: number) => void;

export type NotesInput = {
  title: string;
  platform: Platform;
  sourceUrl: string | null;
  segments: SegmentInput[];
};

export type Recognized = {
  segments: SegmentInput[];
  language: string | null;
  /** `<provider>/<model>`, shown to people as the engine that produced the text. */
  engine: string;
};

/**
 * Every external system Verbatim talks to: video platforms, speech recognition, LLMs.
 * Implemented by packages/platforms. Adapters fail by throwing `JobFailure`; any other error
 * is treated as `internal`. Each call honours `signal` and stops promptly when it aborts:
 * aborting with a `JobFailure` as the reason rethrows that failure; any other abort becomes
 * `canceled`.
 */
export interface Platforms {
  /**
   * Accepts pasted share text too: the first URL an adapter recognises wins. Short links
   * (b23.tv, v.douyin.com) are resolved here, so the result is always canonical.
   * Null = unsupported; a short link that cannot be resolved throws `source_unavailable`.
   */
  recognize(input: string, signal: AbortSignal): Promise<RecognizedSource | null>;
  /**
   * Download audio from a short-lived signed URL the extension captured (douyin, xiaoe), during the
   * import request, into `destDir`. The URL lives only inside this call: it is never written to the
   * database, logs, errors or job details. Expired links fail with `source_unavailable`.
   */
  downloadEphemeral(
    source: RecognizedSource,
    mediaUrl: string,
    destDir: string,
    signal: AbortSignal,
  ): Promise<{ path: string; bytes: number }>;
  fetchMedia(
    input: MediaInput,
    workDir: string,
    signal: AbortSignal,
    onProgress: Progress,
  ): Promise<FetchedMedia>;
  transcribe(
    audio: { path: string; durationMs: number },
    credentials: Credentials,
    signal: AbortSignal,
    onProgress: Progress,
  ): Promise<Recognized>;
  /**
   * `onDraft` receives the whole text written so far each time more arrives, so people can watch
   * the notes being written; `onThinking` does the same for the model's reasoning before it
   * writes. A retry starts both over. Neither is called for the long-video outlines or for a
   * compression rewrite.
   */
  writeNotes(
    input: NotesInput,
    credentials: Credentials,
    signal: AbortSignal,
    onProgress: Progress,
    live?: { onDraft?: (draft: string) => void; onThinking?: (thinking: string) => void },
  ): Promise<{ markdown: string; model: string }>;
  /**
   * Settings-page calls. A provider that refuses or answers nonsense is `{ ok: false }`; only
   * cancellation and timeouts throw.
   */
  testProvider(
    slot: ProviderSlot,
    credentials: Credentials,
    signal: AbortSignal,
  ): Promise<ProviderTestResult>;
  listModels(slot: ProviderSlot, credentials: Credentials, signal: AbortSignal): Promise<ModelList>;
}

export class JobFailure extends Error {
  constructor(
    readonly code: JobErrorCode,
    readonly detail: string | null = null,
  ) {
    super(detail ?? code);
    this.name = "JobFailure";
  }
}
