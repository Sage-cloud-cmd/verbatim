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
 * `source`: a platform the server can reach itself (bilibili audio, a public media URL, a public
 * douyin video through the request its embeddable player makes).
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
  /** Where the platform keeps the video's cover (Bilibili's `pic`), to `fetchCover`; else null. */
  coverUrl: string | null;
  /**
   * A cover taken from the media itself, inside `workDir`: a frame of a video, or an audio file's
   * embedded artwork, already a JPEG. Null for audio without artwork (and for Bilibili's
   * audio-only stream, which has `coverUrl` instead).
   */
  coverPath: string | null;
  /**
   * The series the source turned out to be a part of: a Bilibili video's parts (分 P) when it has
   * several (`key` `bilibili:<bv id lowercase>`, `index` the part, `total` how many, `url` its
   * first part's page). Absent or null otherwise.
   */
  series?: { key: string; title: string; index: number; total: number; url: string } | null;
};

/** What a series' overview is written from: its parts' notes, in order. */
export type SeriesOverviewInput = {
  title: string;
  platform: Platform;
  /** Parts without notes are left out; `index` keeps each one's place. */
  parts: { index: number; title: string; notes: string }[];
};

export type Progress = (percent: number) => void;

/**
 * Receives the text recognised so far while recognition is still going on: the sentences from the
 * start of the audio up to the first stretch that has not come back yet, in order and without a
 * gap. Each call hands over everything so far and begins with exactly what the call before it
 * handed over, so a receiver may keep only what is new. This is something to read while waiting,
 * not the transcript: it carries no speakers, may stop short of the end, and what `transcribe`
 * returns replaces it.
 */
export type PartialText = (sentences: readonly SegmentInput[]) => void;

export type NotesInput = {
  title: string;
  platform: Platform;
  sourceUrl: string | null;
  segments: SegmentInput[];
};

/**
 * Voices still being told apart after the text is done. `ready` never rejects: it resolves with
 * the same transcript cut again at speaker changes, every segment carrying its `speaker`, or with
 * null when there is nothing to add (one voice, the pass failed, or `cancel()` was called).
 * Whoever receives this either awaits `ready` or calls `cancel()`.
 */
export type SpeakersLater = {
  ready: Promise<SegmentInput[] | null>;
  cancel: () => void;
  /**
   * Once `ready` has resolved with null: why no voices were told apart, in a few plain words (as
   * `Recognized.speakersMissing`); null when the wait was called off. Absent from recognizers that
   * cannot say.
   */
  missing?: () => string | null;
};

/** A stretch of the audio, in milliseconds from its start. */
export type AudioSpan = { startMs: number; endMs: number };

export type Recognized = {
  segments: SegmentInput[];
  language: string | null;
  /**
   * `<provider>/<model>`, shown to people as the engine that produced the text; both, joined by
   * " + ", when a second recognizer finished what the first left (`tookOver`).
   */
  engine: string;
  /**
   * Set when the recognizer tells voices apart in a separate pass that was not finished when the
   * text was: the text is returned at once and the speakers follow. Absent when `segments` already
   * carry speakers, or never will.
   */
  speakers?: SpeakersLater;
  /**
   * Stretches that held sound but have no text: every recognizer that had them failed there or
   * heard nothing. In order and apart from each other; the segments have nothing there. Absent
   * when nothing is missing.
   */
  gaps?: AudioSpan[];
  /**
   * Set when voices were to be told apart but the segments carry none and none will follow: why,
   * in a few plain words (one voice, the separate pass failed, the audio is too long for it).
   * Never a provider's own words, a key or a link.
   */
  speakersMissing?: string;
  /**
   * Set when recognizers after the first one did part of the audio (see `Unfinished`): the
   * stretches they recognised, in order, and whether that was all of what came back. `emptied`:
   * stretches the first one failed at that came back without text from them too, which are among
   * the `gaps`.
   */
  tookOver?: { spans: AudioSpan[]; all: boolean; emptied?: AudioSpan[] };
};

/**
 * A recognition of an audio file that stopped short (see `UnfinishedRecognition`). The stretches
 * that came back are kept; only `left` needs another recognizer.
 */
export interface Unfinished {
  /** The stretches still without text, in order. */
  readonly left: readonly AudioSpan[];
  /**
   * For when no recognizer is left to try: what came back as the transcript, `left` becoming its
   * gaps. Throws the failure that stopped recognition instead when that would pass too little off
   * as the transcript: stretches left because an account was refused, or too large a share of the
   * audio. Either way it lets go of what it holds.
   */
  settle(): Recognized;
  /** Lets go of what it holds (a speaker pass still running) when it is neither handed on nor settled. */
  cancel(): void;
}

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
   * Download audio from a short-lived signed URL the extension captured (douyin, xiaoe) into
   * `destDir`. The API calls this right after answering the import request. The URLs live only
   * inside this call: they are never written to the database, logs, errors or job details.
   * Expired links fail with `source_unavailable`.
   *
   * `mediaUrls` is the request's `mediaUrl` followed by its `backupMediaUrls`: each is tried in
   * turn, starting over, when the one before could not be downloaded. A 小鹅通 replay playlist
   * (see `isXiaoeReplayPlaylist` in core) is read segment by segment and only its sound is kept: the
   * returned file is audio, never the video.
   */
  downloadEphemeral(
    source: RecognizedSource,
    mediaUrls: readonly [string, ...string[]],
    destDir: string,
    signal: AbortSignal,
  ): Promise<{ path: string; bytes: number }>;
  /**
   * A Bilibili video's title and its parts (分 P) in order, from Bilibili's public video info (no
   * one's login): `name` is the part's own name, empty when it has none. `source` is a recognised
   * Bilibili video (`/video/BV…`); anything else, a bangumi episode included, and Bilibili
   * refusing, throw a `JobFailure` whose detail says why.
   */
  bilibiliParts(
    source: RecognizedSource,
    signal: AbortSignal,
  ): Promise<{ title: string; parts: { p: number; name: string; durationMs: number | null }[] }>;
  fetchMedia(
    input: MediaInput,
    workDir: string,
    signal: AbortSignal,
    onProgress: Progress,
  ): Promise<FetchedMedia>;
  /**
   * Downloads a cover image from a public address (the same checks as any server-side download:
   * public hosts only, every redirect checked, a few MB at most, an image type) and re-encodes it
   * as a JPEG at most 640 wide in `destDir`, so whatever arrives is never served as is. Returns its
   * path; throws a `JobFailure` when it cannot.
   */
  fetchCover(url: string, destDir: string, signal: AbortSignal): Promise<string>;
  /**
   * Where a platform keeps a video's cover, for videos that never had one fetched: Bilibili's
   * video info (`pic`), YouTube's thumbnail for the id in the link. Null for anything else.
   */
  findCover(
    video: { platform: Platform; sourceUrl: string | null },
    signal: AbortSignal,
  ): Promise<string | null>;
  /**
   * `onPartial`, when given, is handed the text so far as it grows (see `PartialText`).
   * `audio.speakers: false` says only one voice is expected (a lecture): no paid speaker
   * separation is run beside recognition, and the result has no `speakers`.
   *
   * A piece of the audio that fails does not fail the rest: when some of it cannot be recognised,
   * this throws an `UnfinishedRecognition` holding what came back. `options.unfinished` is such a
   * one from an earlier recognizer of the same audio: then only its `left` stretches are
   * recognised here, everything else is kept as it came back (text so far and progress go on from
   * there), and this call owns it from then on. `options.handOver`: another recognizer is there to
   * take what this one leaves, so it may stop early when its provider looks down; without one it
   * keeps going (only an account refusal stops it). `options.log` takes lines for the job's log:
   * times, counts and codes, never text, keys or links.
   */
  transcribe(
    audio: { path: string; durationMs: number; speakers?: boolean },
    credentials: Credentials,
    signal: AbortSignal,
    onProgress: Progress,
    onPartial?: PartialText,
    options?: { unfinished?: Unfinished; handOver?: boolean; log?: (line: string) => void },
  ): Promise<Recognized>;
  /**
   * `onDraft` receives the whole text written so far each time more arrives, so people can watch
   * the notes being written; `onThinking` does the same for the model's reasoning before it
   * writes. A retry starts both over. Neither is called for the long-video outlines or for a
   * compression rewrite. `log` gets one line on where the time went, for the worker's log.
   */
  writeNotes(
    input: NotesInput,
    credentials: Credentials,
    signal: AbortSignal,
    onProgress: Progress,
    live?: {
      onDraft?: (draft: string) => void;
      onThinking?: (thinking: string) => void;
      log?: (line: string) => void;
    },
  ): Promise<{ markdown: string; model: string }>;
  /**
   * A series' overview from its parts' notes (`SeriesOverview` in the contract): a few sentences
   * on what the whole covers, then one line per part, in Markdown. No live draft.
   */
  writeSeriesOverview(
    input: SeriesOverviewInput,
    credentials: Credentials,
    signal: AbortSignal,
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

/**
 * `transcribe` failed after part of the audio came back. `unfinished` holds that part, for the
 * next recognizer to finish (`transcribe`'s `options.unfinished`) or, with none left, to `settle`.
 * Code and detail say why recognition stopped, as any failure's do.
 */
export class UnfinishedRecognition extends JobFailure {
  constructor(
    code: JobErrorCode,
    detail: string | null,
    readonly unfinished: Unfinished,
  ) {
    super(code, detail);
    this.name = "UnfinishedRecognition";
  }
}
