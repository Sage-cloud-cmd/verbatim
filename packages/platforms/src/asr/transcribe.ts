import type { SegmentInput } from "@verbatim/contract";
import {
  type AudioSpan,
  type Credentials,
  formatTimestamp,
  JobFailure,
  type PartialText,
  type Progress,
  type Recognized,
  type SpeakersLater,
  timesSentences,
  type Unfinished,
  UnfinishedRecognition,
} from "@verbatim/core";
import { classifyProblem, HttpFailure, providerFailure, throwIfAborted } from "../failures";
import { type PlannedChunk, planChunks, planWithin, type Silences } from "../media/chunks";
import { detectSilences, extractMp3, extractPcm, type MediaTools } from "../media/tools";
import { wavFromPcm } from "../media/wav";
import { type CallPolicy, type Fetch, TRANSCRIBE_POLICY } from "../net/http";
import { Gate, runEach } from "../pool";
import { openAiBase, providerLabel } from "../providers/endpoints";
import { Tally } from "../usage";
import { type ChunkWords, DASHSCOPE_MAX_CHUNK_MS, transcribeDashscopeChunk } from "./dashscope";
import {
  DIARIZE_MAX_MS,
  diarizeDashscope,
  diarizeFailureReason,
  speakersFailedBecause,
} from "./diarize";
import {
  ELEVENLABS_MAX_CHUNK_MS,
  ELEVENLABS_MAX_LANES,
  transcribeElevenlabsChunk,
} from "./elevenlabs";
import {
  chunkSentences,
  OPENAI_MAX_CHUNK_MS,
  OPENAI_MAX_LANES,
  TIMED_WHISPER_MAX_CHUNK_MS,
  transcribeWav,
} from "./openai";
import { withPatience } from "./patience";
import { sentencesFromWords, type Word } from "./sentences";
import { assignSpeakers, MAX_SPEAKERS, type Turn } from "./speakers";
import {
  transcribeVolcengineChunk,
  VOLCENGINE_MAX_CHUNK_MS,
  VOLCENGINE_MAX_LANES,
} from "./volcengine";

export type TranscribeContext = {
  fetch: Fetch;
  userAgent: string;
  tools: MediaTools;
  /** Most chunks recognised side by side; an engine may keep to fewer. */
  concurrency: number;
  /** Multiplies the diarization job's pauses (status checks, retries); tests shrink it. */
  diarizeTimeScale?: number;
  /**
   * Multiplies the pauses between attempts at a chunk: the short ones after a failed request and
   * the long ones between whole rounds (see `withPatience`). Tests shrink it.
   */
  retryTimeScale?: number;
  /**
   * Longest 百炼 chunk, in place of `DASHSCOPE_MAX_CHUNK_MS`. Tests built on tones of a minute or
   * more set it to two minutes, so each tone stays one chunk.
   */
  dashscopeChunkMs?: number;
};

/**
 * How much of the audio's sound may be missing from a transcript that is still handed over, when
 * no recognizer could do those stretches. Up to a fifth, the person has the rest and is told
 * which minutes are missing; past that the transcript no longer serves for reading, notes or
 * questions, and that much failing points at a provider in trouble rather than at a few pieces of
 * audio, so transcribing again later is the better outcome.
 */
export const MAX_MISSING_SHARE = 0.2;

/**
 * When a recognizer that is not refused for its account is given no more of this audio: at least
 * `DOWN_AFTER` of the last `DOWN_WITHIN` pieces it finished failed with trouble that outlasted
 * their retries (too many requests, a 5xx, a connection that dropped or went quiet). That is a
 * provider that is down, from the start or since a while, where every further piece would wait
 * out the same retries; judged by the latest pieces, an outage that begins late in a long video
 * is noticed as soon as one that begins at once. Failures here and there among pieces that come
 * back are bad luck, and so are answers the provider gave (a request turned down, a broken
 * answer, no voice heard): they stop nothing.
 */
const DOWN_AFTER = 3;
const DOWN_WITHIN = 4;

/**
 * How much sound above an ordinary pause (`PlannedChunk.soundMs`) makes a recognizer's "nobody
 * speaks here" worth a second opinion. Under a second it is a cough, a click or room tone, and the
 * answer is believed. From a second on, someone may have said something: 百炼's `400 CLIENT_ERROR`
 * (also what it answers to music) is not asked again, since the same request gets the same answer,
 * but left for the next recognizer; and an empty answer from one that took over a stretch the
 * first could not do at all leaves it missing instead of passed off as silence.
 */
const SOUND_MS = 1_000;

/** The chunk policy with its pauses between attempts scaled by `ctx.retryTimeScale`. */
function chunkPolicy(ctx: TranscribeContext): CallPolicy {
  const scale = ctx.retryTimeScale ?? 1;
  if (scale === 1) return TRANSCRIBE_POLICY;
  return { ...TRANSCRIBE_POLICY, delaysMs: TRANSCRIBE_POLICY.delaysMs.map((ms) => ms * scale) };
}

/**
 * A recognizer seen from the chunk loop: how long a chunk may be, how many run side by side, what
 * one chunk yields and, for word-timed engines that can tell voices apart, the whole-audio job
 * that says who speaks when.
 */
type Engine =
  | {
      kind: "words";
      maxChunkMs: number;
      lanes: number;
      run: (chunk: PlannedChunk, signal: AbortSignal) => Promise<ChunkWords>;
      /** Whether this recognizer has a pass that tells voices apart, whether or not it runs. */
      tellsVoices: boolean;
      diarize: ((signal: AbortSignal) => Promise<Turn[]>) | null;
    }
  | {
      kind: "text";
      maxChunkMs: number;
      lanes: number;
      run: (chunk: PlannedChunk, signal: AbortSignal) => Promise<SegmentInput[]>;
    };

function engineFor(
  ctx: TranscribeContext,
  audio: { path: string; durationMs: number; speakers?: boolean },
  credentials: Credentials,
): Engine {
  const http = { fetch: ctx.fetch, userAgent: ctx.userAgent };
  const policy = chunkPolicy(ctx);
  if (credentials.provider === "dashscope") {
    const diarize = (signal: AbortSignal) =>
      diarizeDashscope(
        { ...http, timeScale: ctx.diarizeTimeScale },
        credentials,
        audio.path,
        signal,
      );
    return {
      kind: "words",
      maxChunkMs: ctx.dashscopeChunkMs ?? DASHSCOPE_MAX_CHUNK_MS,
      lanes: ctx.concurrency,
      run: async (chunk, signal) => {
        const mp3 = await extractMp3(ctx.tools, audio.path, chunk, signal);
        return transcribeDashscopeChunk(http, credentials, mp3, chunk, policy, signal);
      },
      tellsVoices: true,
      diarize: audio.speakers !== false && audio.durationMs <= DIARIZE_MAX_MS ? diarize : null,
    };
  }
  if (credentials.provider === "volcengine_speech") {
    return {
      kind: "words",
      maxChunkMs: VOLCENGINE_MAX_CHUNK_MS,
      lanes: Math.min(ctx.concurrency, VOLCENGINE_MAX_LANES),
      run: async (chunk, signal) => {
        const mp3 = await extractMp3(ctx.tools, audio.path, chunk, signal);
        return transcribeVolcengineChunk(http, credentials, mp3, chunk, policy, signal);
      },
      tellsVoices: false,
      diarize: null,
    };
  }
  if (credentials.provider === "elevenlabs") {
    return {
      kind: "words",
      maxChunkMs: ELEVENLABS_MAX_CHUNK_MS,
      lanes: Math.min(ctx.concurrency, ELEVENLABS_MAX_LANES),
      run: async (chunk, signal) => {
        const mp3 = await extractMp3(ctx.tools, audio.path, chunk, signal);
        return transcribeElevenlabsChunk(http, credentials, mp3, chunk, policy, signal);
      },
      tellsVoices: false,
      diarize: null,
    };
  }
  const base = openAiBase(credentials, "asr");
  return {
    kind: "text",
    // Sentences the recognizer times itself do not get vaguer with longer chunks.
    maxChunkMs: timesSentences(base, credentials.model)
      ? TIMED_WHISPER_MAX_CHUNK_MS
      : OPENAI_MAX_CHUNK_MS,
    lanes: Math.min(ctx.concurrency, OPENAI_MAX_LANES),
    run: async (chunk, signal) => {
      const pcm = await extractPcm(ctx.tools, audio.path, chunk, signal);
      const heard = await transcribeWav(http, base, credentials, wavFromPcm(pcm), policy, signal);
      return chunkSentences(heard, chunk);
    },
  };
}

type Diarized = { turns: Turn[] } | { error: unknown };

type Beside = {
  /** Never rejects: the turns, or why there are none. */
  settled: Promise<Diarized>;
  /** What `settled` resolved with, or null while the job is still running. */
  outcome: () => Diarized | null;
  /** Aborts the job if it is still running and waits until it has let go of the audio. */
  stop: () => Promise<unknown>;
};

/** Starts diarization next to chunk recognition, under its own signal tied to the job's. */
function startBeside(
  diarize: (signal: AbortSignal) => Promise<Turn[]>,
  signal: AbortSignal,
): Beside {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal.reason);
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  let outcome: Diarized | null = null;
  const settled = diarize(controller.signal)
    .then(
      (turns): Diarized => ({ turns }),
      (error: unknown): Diarized => ({ error }),
    )
    .then((result) => {
      signal.removeEventListener("abort", onAbort);
      outcome = result;
      return result;
    });
  return {
    settled,
    outcome: () => outcome,
    stop: () => {
      controller.abort();
      return settled;
    },
  };
}

/** What one recognizer made of one piece of the audio: timed words, or sentences it timed itself. */
type Heard = { words: Word[] } | { sentences: SegmentInput[] };

/**
 * Why a piece is still without text. `account`: a recognizer's account was refused, before or
 * while the piece was tried. `failed`: no answer to go by (trouble that outlasted the retries, a
 * timeout, a broken answer, a request turned down), and none from a recognizer that took it over
 * either. `unheard`: 百炼 hears no voice where there is sound (see `SOUND_MS`), and no other
 * recognizer had a say: that answer is honest, often music, so it does not count against
 * `MAX_MISSING_SHARE`; `failed` pieces do.
 */
type Short = "account" | "failed" | "unheard";

/**
 * A stretch of the audio and what has become of it: planned for the first recognizer, and cut
 * finer for a later one that takes shorter chunks.
 */
type Piece = PlannedChunk & {
  heard: Heard | null;
  /** Which recognizer of the work heard it: 0 for the first, 1 for the next… */
  round: number | null;
  /** 百炼's `400 CLIENT_ERROR`, when that is why it came back without words. */
  refusal: HttpFailure | null;
  /** Why it has no text yet, once a recognizer had it. */
  short: Short | null;
  /**
   * The recognizer that took it over after the first had failed at it, and came back without
   * text too: it stays missing, and the takeover says so.
   */
  emptiedBy: number | null;
  /** What left it short: a `JobFailure` fit to show, or a bug as it was thrown. */
  failure: unknown;
};

/**
 * Who speaks when: the pass beside recognition (and how its provider is named), or why there is
 * none, in plain words (null: nobody asked, or there is nothing to say).
 */
type Voices = { beside: Beside; label: string } | { none: string | null };

/** Why voices were not told apart, in a few plain words (`Recognized.speakersMissing`). */
const ONE_VOICE = "只听出一个人的声音";
const TOO_MANY_VOICES = "说话人分离的结果不可用：分出的人数超出了能标注的范围";
const TOO_LONG_FOR_VOICES = "音频超过 2 小时，说话人分离只做 2 小时以内的音频";
const NO_VOICES_HERE = "这个语音识别服务不能区分说话人";

/**
 * Why no pass is run beside this recognizer when it might have been: audio too long for 百炼's
 * pass, or speakers asked of a recognizer without one. Null when they were not asked for.
 */
function noVoicesBecause(
  engine: Engine,
  audio: { durationMs: number; speakers?: boolean },
): string | null {
  if (engine.kind === "words" && engine.tellsVoices) {
    return audio.speakers !== false && audio.durationMs > DIARIZE_MAX_MS
      ? TOO_LONG_FOR_VOICES
      : null;
  }
  return audio.speakers === true ? NO_VOICES_HERE : null;
}

/** Everything about one audio file's recognition, handed from one recognizer to the next. */
type Work = {
  silences: Silences;
  pieces: Piece[];
  /** How much of the audio may be speech: every piece's `speechMs`, as first planned. */
  totalMs: number;
  /** The engine (`<provider>/<model>`) of each recognizer that had a turn, in order. */
  rounds: string[];
  voices: Voices;
  /** The job's signal: what a pass still running, or the wait for it, ends with. */
  signal: AbortSignal;
  log: (line: string) => void;
};

function freshPiece(chunk: PlannedChunk): Piece {
  return {
    ...chunk,
    heard: null,
    round: null,
    refusal: null,
    short: null,
    emptiedBy: null,
    failure: null,
  };
}

const hasText = (heard: Heard | null): boolean =>
  heard !== null && ("words" in heard ? heard.words.length > 0 : heard.sentences.length > 0);

const heardMs = (pieces: readonly Piece[]) =>
  pieces.reduce((sum, piece) => sum + (piece.heard === null ? 0 : piece.speechMs), 0);

/**
 * The pieces `pick` takes, as stretches of the audio: neighbours in the list (with at most dead
 * silence between them) make one stretch.
 */
function stretchesOf(pieces: readonly Piece[], pick: (piece: Piece) => boolean): AudioSpan[] {
  const spans: AudioSpan[] = [];
  let open = false;
  for (const piece of pieces) {
    const last = spans.at(-1);
    if (!pick(piece)) open = false;
    else if (open && last) last.endMs = piece.endMs;
    else {
      spans.push({ startMs: piece.startMs, endMs: piece.endMs });
      open = true;
    }
  }
  return spans;
}

/** Stretches for a log line (where in the video, never what was said): the first few, then how many. */
function describeSpans(spans: readonly AudioSpan[]): string {
  const shown = spans
    .slice(0, 5)
    .map((span) => `${formatTimestamp(span.startMs)}–${formatTimestamp(span.endMs)}`);
  return spans.length > 5 ? `${shown.join("、")} 等 ${spans.length} 段` : shown.join("、");
}

/**
 * The transcript of the pieces, in order. Words are cut into sentences across pieces, but never
 * across one without text: a sentence spanning a gap would hide it. Sentences from a recognizer
 * without word times stay as it gave them. With `turns`, everything said gets the voice of its
 * time, numbered the same throughout.
 */
function transcriptOf(pieces: readonly Piece[], turns: readonly Turn[]): SegmentInput[] {
  // Every word, and every sentence as one word, in order: voices are assigned to all at once.
  const said: Word[] = [];
  for (const { heard } of pieces) {
    if (heard === null) continue;
    if ("words" in heard) said.push(...heard.words);
    else {
      for (const { startMs, endMs, text } of heard.sentences) {
        said.push({ startMs, endMs, text, punctuation: "" });
      }
    }
  }
  const voiced = turns.length > 0 ? assignSpeakers(said, turns) : said;
  const segments: SegmentInput[] = [];
  let run: Word[] = [];
  const flush = () => {
    if (run.length > 0) segments.push(...sentencesFromWords(run));
    run = [];
  };
  let at = 0;
  for (const { heard } of pieces) {
    if (heard === null) flush();
    else if ("words" in heard) {
      run.push(...voiced.slice(at, at + heard.words.length));
      at += heard.words.length;
    } else {
      flush();
      for (const { startMs, endMs, text } of heard.sentences) {
        const speaker = voiced[at++]?.speaker;
        segments.push(
          speaker === undefined ? { startMs, endMs, text } : { startMs, endMs, text, speaker },
        );
      }
    }
  }
  flush();
  return segments;
}

/**
 * The sentences that are settled once the words of the audio up to some chunk are in and more
 * chunks are to come: cut as the final ones are, all but the last. The last one may go on into
 * the next chunk (a cut in mid-sentence), or take in what follows it; every sentence before it
 * comes out the same however many words follow. That holds because word times never go
 * backwards: `sentencesFromWords` then only ever changes its last sentence when words are added.
 */
export function settledSentences(words: readonly Word[]): SegmentInput[] {
  return sentencesFromWords(words).slice(0, -1);
}

/**
 * What can be read of the pieces from the start that have come back, while more are to come:
 * their transcript, less its last sentence when that is made of words the next piece may go on
 * with (see `settledSentences`). Sentences a recognizer timed itself are final as they come.
 */
function settledOf(run: readonly Piece[]): SegmentInput[] {
  const segments = transcriptOf(run, []);
  const last = run.findLast((piece) => hasText(piece.heard))?.heard;
  return last && "words" in last ? segments.slice(0, -1) : segments;
}

/**
 * Follows the pieces as they come back, in whatever order, and hands `onPartial` the text of the
 * unbroken run of pieces with an answer from the start of the audio each time that text grows.
 * Pieces that are in but have an unfinished one before them wait for it. On a recognizer that
 * takes over, it goes on from what the one before had handed over. Nothing is handed over once
 * every piece is in: that text is the transcript, about to be returned.
 */
function textSoFar(work: Work, onPartial: PartialText | undefined): () => void {
  if (onPartial === undefined) return () => {};
  const run = () => {
    const end = work.pieces.findIndex((piece) => piece.heard === null);
    return end === -1 ? work.pieces : work.pieces.slice(0, end);
  };
  let reach = run().length;
  let given = settledOf(run()).length;
  return () => {
    const now = run();
    if (now.length === reach) return;
    reach = now.length;
    if (now.length === work.pieces.length) return;
    const sentences = settledOf(now);
    if (sentences.length <= given) return;
    given = sentences.length;
    onPartial(sentences);
  };
}

/**
 * The pieces' transcript with what the pass found, and when no voices come out of it, why: the
 * pass failed (one log line with kinds and codes, never a key or a link; diarization never fails
 * a transcript), only one voice was heard, or more than can be numbered.
 */
function withVoices(
  outcome: Diarized,
  pieces: readonly Piece[],
  work: Work,
  label: string,
): { segments: SegmentInput[]; missing: string | null } {
  if ("error" in outcome) {
    work.log(`说话人分离没有完成，本次转写不区分说话人：${diarizeFailureReason(outcome.error)}`);
    return {
      segments: transcriptOf(pieces, []),
      missing: speakersFailedBecause(outcome.error, label),
    };
  }
  const segments = transcriptOf(pieces, outcome.turns);
  if (segments.some((segment) => segment.speaker !== undefined)) return { segments, missing: null };
  const voices = new Set(outcome.turns.map((turn) => turn.speaker)).size;
  return { segments, missing: voices > MAX_SPEAKERS ? TOO_MANY_VOICES : ONE_VOICE };
}

/**
 * The speakers for a text that did not wait for them: the same pieces, cut into sentences again
 * once the turns are in. Nothing to add when fewer than two voices come out of it, or when the
 * wait was called off (by `cancel`, or by the job's own signal); `missing` then says why, unless
 * it was called off.
 */
function speakersLater(
  beside: Beside,
  pieces: readonly Piece[],
  work: Work,
  label: string,
): SpeakersLater {
  let cancelled = false;
  let missing: string | null = null;
  const ready = beside.settled.then((outcome) => {
    if (cancelled || work.signal.aborted) return null;
    const told = withVoices(outcome, pieces, work, label);
    missing = told.missing;
    return told.missing === null ? told.segments : null;
  });
  return {
    ready,
    cancel: () => {
      cancelled = true;
      void beside.stop();
    },
    missing: () => missing,
  };
}

function stopVoices(work: Work): Promise<unknown> {
  return "beside" in work.voices ? work.voices.beside.stop() : Promise.resolve();
}

/**
 * The transcript the work comes to as it stands: pieces still without text become its gaps, its
 * engine names every recognizer that heard part of it, and voices are added as with any text.
 */
function finish(work: Work): Recognized {
  // What the speakers are added to, should they come later.
  const pieces = [...work.pieces];
  const said = (piece: Piece) => hasText(piece.heard);
  // The recognizers that made text, or took over a stretch and came back without it: one name
  // for each, even when both are the same service (two accounts of it), so a takeover of part of
  // the audio always reads as one (" + ").
  const turns = new Set<number>();
  for (const piece of pieces) {
    if (said(piece) && piece.round !== null) turns.add(piece.round);
    if (piece.emptiedBy !== null) turns.add(piece.emptiedBy);
  }
  const names = [...turns].sort((a, b) => a - b).map((turn) => work.rounds[turn] ?? "");
  const result: Recognized = {
    segments: [],
    language: null,
    engine: names.length > 0 ? names.join(" + ") : (work.rounds.at(-1) ?? ""),
  };
  const gaps = stretchesOf(pieces, (piece) => piece.heard === null);
  if (gaps.length > 0) result.gaps = gaps;
  const later = stretchesOf(pieces, (piece) => said(piece) && (piece.round ?? 0) > 0);
  const emptied = stretchesOf(pieces, (piece) => piece.heard === null && piece.emptiedBy !== null);
  if (later.length > 0 || emptied.length > 0) {
    result.tookOver = {
      spans: later,
      all: !pieces.some((piece) => said(piece) && piece.round === 0),
      ...(emptied.length > 0 ? { emptied } : {}),
    };
  }
  if (!pieces.some((piece) => hasText(piece.heard))) {
    // Nothing for speakers to be added to.
    void stopVoices(work);
    return result;
  }
  const voices = work.voices;
  if (!("beside" in voices)) {
    result.segments = transcriptOf(pieces, []);
    if (voices.none !== null) result.speakersMissing = voices.none;
    return result;
  }
  const outcome = voices.beside.outcome();
  if (outcome === null) {
    result.segments = transcriptOf(pieces, []);
    result.speakers = speakersLater(voices.beside, pieces, work, voices.label);
    return result;
  }
  const told = withVoices(outcome, pieces, work, voices.label);
  result.segments = told.segments;
  if (told.missing !== null) result.speakersMissing = told.missing;
  return result;
}

const forAccount = (failure: unknown) =>
  failure instanceof JobFailure &&
  (failure.code === "asr_quota_exceeded" || failure.code === "asr_auth_failed");

/**
 * Why the pieces still without text have none: an account refused first, then the earliest
 * failure, then the earliest piece nobody heard words in.
 */
function reasonOf(pieces: readonly Piece[]): unknown {
  const left = pieces.filter((piece) => piece.heard === null);
  const first = (short: Short) => left.find((piece) => piece.short === short);
  return (first("account") ?? first("failed") ?? left[0])?.failure ?? null;
}

/** The failure that says recognition stopped short, holding the work for whoever comes next. */
function stoppedShort(work: Work, why: unknown): UnfinishedRecognition {
  const code = why instanceof JobFailure ? why.code : "internal";
  const detail = why instanceof JobFailure ? why.detail : null;
  return new UnfinishedRecognition(code, detail, new Carry(work));
}

/** A whole number of percent, for log lines. */
const percent = (share: number) => `${Math.round(share * 100)}%`;

/** See `Unfinished.settle`. */
function settleWork(work: Work): Recognized {
  const left = work.pieces.filter((piece) => piece.heard === null);
  const refused = left.find((piece) => piece.short === "account");
  if (refused) throw refused.failure;
  const missingMs = left
    .filter((piece) => piece.short !== "unheard")
    .reduce((sum, piece) => sum + piece.speechMs, 0);
  const missing = work.totalMs > 0 ? missingMs / work.totalMs : 1;
  const gaps = stretchesOf(work.pieces, (piece) => piece.heard === null);
  if (missing > MAX_MISSING_SHARE || !work.pieces.some((piece) => hasText(piece.heard))) {
    work.log(
      `${gaps.length} 段没有识别出来，占可能有人说话部分的 ${percent(missing)}，超过 ${percent(MAX_MISSING_SHARE)}，转录失败`,
    );
    throw reasonOf(work.pieces);
  }
  if (gaps.length > 0) {
    work.log(
      `${gaps.length} 段没有识别出来，记为缺失（占可能有人说话部分的 ${percent(missing)}）：${describeSpans(gaps)}`,
    );
  }
  return finish(work);
}

/** `Unfinished` as this module makes it: the work itself, for the next `transcribe` to go on with. */
class Carry implements Unfinished {
  readonly left: readonly AudioSpan[];
  #work: Work | null;

  constructor(work: Work) {
    this.#work = work;
    this.left = stretchesOf(work.pieces, (piece) => piece.heard === null);
  }

  /** The work, once: whoever takes it owns it from then on. */
  take(): Work | null {
    const work = this.#work;
    this.#work = null;
    return work;
  }

  settle(): Recognized {
    const work = this.take();
    if (work === null) throw new JobFailure("internal");
    try {
      return settleWork(work);
    } catch (error) {
      void stopVoices(work);
      throw error;
    }
  }

  cancel(): void {
    const work = this.take();
    if (work !== null) void stopVoices(work);
  }
}

type Outcome =
  | { heard: Heard; refusal: HttpFailure | null }
  /** `troubled`: trouble that outlasted its retries, which says the provider may be down. */
  | { short: Short; failure: unknown; troubled?: boolean }
  /** No text from this one either, for a piece an earlier recognizer failed at. */
  | { emptied: true };

/**
 * One piece through `engine`, with patience for a provider having a bad moment (`withPatience`).
 * `before` is why an earlier recognizer left it, null for the first. 百炼 hearing no voice is
 * believed where there is no sound to speak of, and where the recognizer before it heard none
 * either; where there is sound it is left as `unheard` for the next one, not asked again. An empty
 * answer is silence, except for a piece holding sound that an earlier recognizer failed at: that
 * stays missing. Whatever goes wrong is the piece's own outcome; only the job's abort is thrown.
 */
async function hear(
  ctx: TranscribeContext,
  engine: Engine,
  piece: Piece,
  before: Short | null,
  gate: Gate,
  signal: AbortSignal,
  label: string,
  spent: Tally,
): Promise<Outcome> {
  const scale = ctx.retryTimeScale ?? 1;
  const sound = piece.soundMs >= SOUND_MS;
  // Both had a say and neither heard words: nobody speaks there.
  const silence: Outcome = { heard: { words: [] }, refusal: null };
  const nothing = (): Outcome =>
    sound && (before === "failed" || before === "account") ? { emptied: true } : silence;
  try {
    if (engine.kind === "words") {
      const found = await withPatience(gate, signal, scale, () => engine.run(piece, signal));
      if (found.usage !== undefined) spent.add(found.usage);
      if (found.refused !== null) {
        if (!sound || before === "unheard") return { heard: { words: [] }, refusal: found.refused };
        return {
          short: "unheard",
          failure: new JobFailure(
            "asr_failed",
            `${label}说有声音的一段里没有人声（HTTP 400 CLIENT_ERROR）`,
          ),
        };
      }
      return found.words.length > 0 ? { heard: { words: found.words }, refusal: null } : nothing();
    }
    const sentences = await withPatience(gate, signal, scale, () => engine.run(piece, signal));
    return sentences.length > 0 ? { heard: { sentences }, refusal: null } : nothing();
  } catch (error) {
    if (signal.aborted) throw error;
    const failure = providerFailure("asr", label, error);
    const troubled = error instanceof HttpFailure && classifyProblem(error.problem) === "transient";
    return { short: forAccount(failure) ? "account" : "failed", failure, troubled };
  }
}

/** Seconds with one decimal, for log lines. */
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** A piece this much slower than the median, and at least `SLOW_PIECE_MS`, is worth a log line. */
const SLOW_PIECE_TIMES = 3;
const SLOW_PIECE_MS = 15_000;

/**
 * The slowest of how long the pieces took, when it stands out: three times the median and at least
 * 15 s, which is a request that hung and was sent again (or a provider slowing down). Null
 * otherwise, so an ordinary transcription adds no log line.
 */
export function slowPiece<P>(
  took: ReadonlyMap<P, number>,
): { piece: P; slowest: string; median: string } | null {
  const entries = [...took.entries()].sort((a, b) => a[1] - b[1]);
  const last = entries.at(-1);
  if (last === undefined) return null;
  const median = entries[Math.floor((entries.length - 1) / 2)]?.[1] ?? 0;
  if (last[1] < SLOW_PIECE_MS || last[1] < median * SLOW_PIECE_TIMES) return null;
  return { piece: last[0], slowest: seconds(last[1]), median: seconds(median) };
}

/**
 * This recognizer's turn: every piece of the work still without text (cut to its measure first),
 * side by side. A piece that fails is left for whoever comes next and the others go on, until the
 * recognizer is refused for its account or looks down (`DOWN_AFTER`): then no more are started,
 * and the pieces it never started are left for the same reason. Returns why this recognizer left
 * anything (its own refusal or failure, not an earlier one's), null when it left nothing.
 */
async function takeTurn(
  ctx: TranscribeContext,
  engine: Engine,
  work: Work,
  label: string,
  onProgress: Progress,
  onPartial: PartialText | undefined,
  handOver: boolean,
): Promise<unknown> {
  const round = work.rounds.length - 1;
  work.pieces = work.pieces.flatMap((piece) =>
    piece.heard === null && piece.endMs - piece.startMs > engine.maxChunkMs
      ? planWithin(piece, work.silences, engine.maxChunkMs).map((chunk) => ({
          ...freshPiece(chunk),
          short: piece.short,
          failure: piece.failure,
        }))
      : [piece],
  );
  const report = () =>
    onProgress(Math.min(99, Math.floor((heardMs(work.pieces) * 100) / work.totalMs)));
  report();
  const arrived = textSoFar(work, onPartial);
  const todo = work.pieces.filter((piece) => piece.heard === null);
  // Why an earlier recognizer left each piece, as it stood when this turn began.
  const before = new Map(todo.map((piece) => [piece, piece.short]));
  const width = Math.max(1, engine.lanes);
  // Every request goes through the gate, the retries too: once the provider has said "too many"
  // (or answered 5xx), half as many are in flight, whichever pieces they belong to.
  const gate = new Gate(width);
  const started = new Set<Piece>();
  // Set by whichever piece ends this recognizer's turn.
  const halt: { why: { short: Short; failure: unknown } | null } = { why: null };
  // For each of the latest pieces this turn finished, in the order they did: whether it failed
  // with trouble.
  const latest: boolean[] = [];
  const finish = (troubled: boolean) => {
    latest.push(troubled);
    if (latest.length > DOWN_WITHIN) latest.shift();
    return latest.filter(Boolean).length >= DOWN_AFTER;
  };
  // What went wrong here, piece by piece, whether or not it became the piece's reason.
  const own = new Map<Piece, { short: Short; failure: unknown }>();
  // How long each piece took here, retries included: what shows a request that hung.
  const took = new Map<Piece, number>();
  // What the answers said this turn cost, for recognizers that say.
  const spent = new Tally();
  await runEach(
    todo,
    () => width,
    work.signal,
    () => halt.why === null,
    async (piece) => {
      started.add(piece);
      const from = performance.now();
      const outcome = await hear(
        ctx,
        engine,
        piece,
        before.get(piece) ?? null,
        gate,
        work.signal,
        label,
        spent,
      );
      took.set(piece, performance.now() - from);
      const down = finish("short" in outcome && outcome.troubled === true);
      if ("heard" in outcome) {
        Object.assign(piece, { ...outcome, round, short: null, emptiedBy: null, failure: null });
        report();
        arrived();
        return;
      }
      if ("emptied" in outcome) {
        // Still missing, and counted so: the earlier recognizer's failure is why.
        piece.short = "failed";
        piece.emptiedBy = round;
        return;
      }
      // Refused for its account, this recognizer did not have a say: an earlier one's reason for
      // the piece stands, as if there had been no recognizer after it.
      own.set(piece, outcome);
      const asBefore = outcome.short === "account" && before.get(piece) != null;
      if (!asBefore) {
        piece.short = outcome.short;
        piece.failure = outcome.failure;
      }
      // Stopping a provider that looks down only helps when another can take the rest: alone,
      // every piece it is still sent may yet come back, and one it is not sent never does.
      if (outcome.short === "account" || (down && handOver)) halt.why ??= outcome;
    },
  );
  const stop = halt.why;
  const unstarted = todo.filter((piece) => !started.has(piece));
  for (const piece of unstarted) {
    // Never tried here: why an earlier recognizer left it still stands; otherwise why this one stopped.
    if (stop !== null && before.get(piece) == null) {
      piece.short = stop.short;
      piece.failure = stop.failure;
    }
  }
  // What the log needs: counts, times and codes, never what was said.
  const where = (pieces: readonly Piece[]) => {
    const picked = new Set(pieces);
    return describeSpans(stretchesOf(work.pieces, (piece) => picked.has(piece)));
  };
  const used = spent.line();
  if (used !== null) work.log(`${label}${used}`);
  const slow = slowPiece(took);
  if (slow !== null) {
    work.log(
      `${label}有一段特别慢：${slow.slowest}，${took.size} 段的中位是 ${slow.median}：` +
        where([slow.piece]),
    );
  }
  const empty = todo.filter((piece) => piece.heard !== null && !hasText(piece.heard));
  if (empty.length > 0) {
    work.log(
      `${label}有 ${empty.length} 段没有识别出文字（共 ${todo.length} 段），按没有人说话处理：${where(empty)}`,
    );
  }
  const unheard = todo.filter((piece) => piece.heard === null && piece.short === "unheard");
  if (unheard.length > 0) {
    work.log(`${label}有 ${unheard.length} 段有声音却没有听出文字：${where(unheard)}`);
  }
  const emptied = todo.filter((piece) => piece.emptiedBy === round);
  if (emptied.length > 0) {
    work.log(`${label}在前面没识别出来的 ${emptied.length} 段里也没识别出文字：${where(emptied)}`);
  }
  if (stop !== null) {
    const code = stop.failure instanceof JobFailure ? stop.failure.code : "internal";
    work.log(`${label}不再接新的段（${code}），${unstarted.length} 段没有开始`);
  }
  const failed = new Set(
    todo.filter(
      (piece) => piece.heard === null && piece.short !== "unheard" && piece.emptiedBy !== round,
    ),
  );
  if (failed.size > 0) {
    const codes = new Set(
      [...failed].map((piece) =>
        piece.failure instanceof JobFailure ? piece.failure.code : "internal",
      ),
    );
    work.log(
      `${label}有 ${failed.size} 段没有识别出来（${[...codes].join("、")}）：${where([...failed])}`,
    );
  }
  const mine = todo.flatMap((piece) => own.get(piece) ?? []);
  const first = (short: Short) => mine.find((outcome) => outcome.short === short)?.failure;
  const left = first("failed") ?? first("unheard");
  if (stop !== null) return stop.failure;
  if (left !== undefined) return left;
  if (emptied.length > 0) {
    return new JobFailure("asr_failed", `${label}在前面没识别出来的段里也没识别出文字`);
  }
  return null;
}

/**
 * Cuts the normalised audio at silences, recognises the chunks side by side and returns sentences
 * in order. Only chunks that are dead silence throughout are never sent: what is merely quiet may
 * be speech (see `Silences`). A provider that is having a bad moment (too many requests, a 5xx, a
 * dropped connection) is given time instead of failing the transcript (see `withPatience`).
 *
 * A chunk the recognizer finds no words in is an empty chunk, not a failure: sound is not always
 * speech. Only when no chunk has words is there no transcript: no segments come back (the worker
 * says so), unless 百炼 refused a chunk outright, which then is the failure, since that answer
 * is also how it turns down a request that is wrong in itself. For that reason its refusal of a
 * chunk that holds sound (`SOUND_MS`) is not taken for silence either: asked once more, the chunk
 * is then left for the next recognizer, and with none left to hear words in it, it is a gap.
 *
 * A chunk that fails does not take the others with it: they go on, and what came back is kept.
 * When chunks are left without text, this throws an `UnfinishedRecognition` that holds the rest;
 * handed to the next recognizer (`options.unfinished`), only the chunks left are sent there, cut
 * again to its measure, and the transcript is everything put together in time order. A
 * recognizer refused for its account, or failing chunks in a row, is given no more chunks.
 *
 * For 百炼, speakers are told apart by a whole-audio job that runs alongside and usually takes
 * longer than the text (measured: a 12-minute video's text in under a minute, its speakers in
 * almost three). The text does not wait for it: if the job is done when the chunks are, the
 * sentences carry speakers; if not, they come back without and `speakers` delivers them later.
 * The job goes on through a recognizer that takes over, and its turns apply to all the text.
 *
 * While chunks are still out, `onPartial` is handed what can already be read: the text of the
 * chunks that are in, as far as they reach from the start without a gap (see `PartialText`).
 */
export async function transcribe(
  ctx: TranscribeContext,
  audio: { path: string; durationMs: number; speakers?: boolean },
  credentials: Credentials,
  signal: AbortSignal,
  onProgress: Progress,
  onPartial?: PartialText,
  options: { unfinished?: Unfinished; handOver?: boolean; log?: (line: string) => void } = {},
): Promise<Recognized> {
  throwIfAborted(signal);
  const log = options.log ?? ((line: string) => console.warn(line));
  const carried = options.unfinished instanceof Carry ? options.unfinished.take() : null;
  const label = providerLabel(credentials);
  const name = `${credentials.provider}/${credentials.model}`;
  let engine: Engine;
  try {
    engine = engineFor(ctx, audio, credentials);
  } catch (error) {
    // A recognizer that cannot even be asked leaves what it was handed as it was.
    if (carried === null) throw providerFailure("asr", label, error);
    carried.log = log;
    throw stoppedShort(carried, providerFailure("asr", label, error));
  }
  let work: Work;
  if (carried !== null) {
    work = carried;
    work.signal = signal;
    work.log = log;
  } else {
    const silences = await detectSilences(ctx.tools, audio.path, audio.durationMs, signal);
    const chunks = planChunks(audio.durationMs, silences, engine.maxChunkMs);
    if (chunks.length === 0) return { segments: [], language: null, engine: name };
    throwIfAborted(signal);
    work = {
      silences,
      pieces: chunks.map(freshPiece),
      totalMs: chunks.reduce((sum, chunk) => sum + chunk.speechMs, 0),
      rounds: [],
      voices: { none: null },
      signal,
      log,
    };
  }
  work.rounds.push(name);
  if ("none" in work.voices) {
    if (engine.kind === "words" && engine.diarize !== null) {
      work.voices = { beside: startBeside(engine.diarize, signal), label };
    } else if (work.voices.none === null) {
      work.voices = { none: noVoicesBecause(engine, audio) };
    }
  }
  let why: unknown;
  try {
    why = await takeTurn(
      ctx,
      engine,
      work,
      label,
      onProgress,
      onPartial,
      options.handOver === true,
    );
  } catch (error) {
    // The job's abort (or a bug): what runs beside goes with it.
    await stopVoices(work);
    throw providerFailure("asr", label, error);
  }
  if (work.pieces.some((piece) => piece.heard === null)) {
    // Said as this recognizer's own reason, for whoever keeps track of how each one fares.
    throw stoppedShort(work, why ?? reasonOf(work.pieces));
  }
  if (!work.pieces.some((piece) => hasText(piece.heard))) {
    await stopVoices(work);
    const refused = work.pieces.find((piece) => piece.refusal !== null)?.refusal;
    if (refused) throw providerFailure("asr", label, refused);
  }
  const result = finish(work);
  onProgress(100);
  return result;
}
