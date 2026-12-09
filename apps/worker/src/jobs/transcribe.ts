import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { Segment, SegmentInput, TranscriptOrigin } from "@verbatim/contract";
import {
  type AudioSpan,
  audioMime,
  type Credentials,
  describeJobError,
  type FetchedMedia,
  formatTimestamp,
  JobFailure,
  type MediaInput,
  noAudioReason,
  normalizeSegments,
  type Recognized,
  type SpeakersLater,
  type Unfinished,
  UnfinishedRecognition,
} from "@verbatim/core";
import {
  allSegments,
  appendTextSoFar,
  beginTextSoFar,
  coverFile,
  credentialsOf,
  DAY_MS,
  type DataPaths,
  type Db,
  findSharedTranscript,
  findTranscript,
  finishJob,
  mediaRetentionMs,
  noteSlotRefusal,
  type ProviderRow,
  placeInSeries,
  providerRow,
  recordSharedTranscript,
  recordTranscript,
  type SharedTranscript,
  saveMediaFile,
  settleSpeakers,
  storedAudio,
  updateVideo,
  type VideoRow,
  videoById,
} from "@verbatim/db";
import { type AsrRefusal, type JobContext, LeaseLost } from "../context";
import { saveCover } from "../covers";
import { latestEvery } from "../throttle";

/**
 * Where the worker reads a video's audio from: what the server already holds (an original still
 * waiting, the audio an attempt that failed left behind, the audio kept after an earlier
 * transcription), and the platform only without it. Transcribing again therefore never asks the
 * platform again: that spares Douyin's small daily budget, saves the download everywhere, and
 * keeps a video transcribable after its uploader has deleted it.
 */
export function mediaInput(
  db: Db,
  video: VideoRow,
  paths: DataPaths,
  retentionMs: number | null,
  now: number,
): MediaInput {
  const audio = storedAudio(db, paths, video.id, retentionMs, now);
  if (audio) return { kind: "file", ...audio };
  const { platform, sourceUrl, sourceKey } = video;
  const fetched =
    platform === "bilibili" ||
    platform === "web" ||
    platform === "douyin" ||
    platform === "xuecheng";
  if (fetched && sourceUrl && sourceKey) {
    return { kind: "source", source: { platform, canonicalUrl: sourceUrl, sourceKey } };
  }
  throw new JobFailure("source_unavailable", noAudioReason(platform));
}

/** What the unused `media_files.expires_at` gets while audio is kept for good: 100 years. */
const KEPT_FOR_GOOD_MS = 36_500 * DAY_MS;

/** Adapters must not echo keys, but if one does, the key never reaches the database. */
export function redactKey(error: unknown, credentials: Credentials): unknown {
  if (error instanceof JobFailure && error.detail?.includes(credentials.apiKey)) {
    return new JobFailure(error.code, error.detail.replaceAll(credentials.apiKey, "***"));
  }
  return error;
}

type Speech = {
  segments: SegmentInput[];
  language: string | null;
  engine: string | null;
  /** Why the slots before the one that worked were left, when it was not the first. */
  backupBecause?: string;
  speakers?: SpeakersLater;
  /** Stretches with sound but no text (see `Recognized.gaps`). */
  gaps?: AudioSpan[];
  /** Why voices were not told apart although they were asked for (see `Recognized.speakersMissing`). */
  speakersMissing?: string;
};

/** Why a transcript has no speakers when the backup started over from nothing without them. */
const BACKUP_WITHOUT_VOICES = "这次全部由兜底那家转写，没有区分说话人";
/** Why a transcript has no speakers when the wait for them was called off by the worker stopping. */
const VOICES_INTERRUPTED = "说话人分离被服务重启打断了，「重新转录」可以补上";

/** A person's speech-recognition slots, in the order they are tried. */
const ASR_SLOTS = ["asr_primary", "asr_backup"] as const;

function noRecognizer(): JobFailure {
  return new JobFailure("asr_not_configured", "请先在设置里配置语音识别服务");
}

type AsrSlot = (typeof ASR_SLOTS)[number];

/** What a transcription is told when every recognizer of its owner is refusing. */
const REFUSED_DETAIL: Record<AsrRefusal["code"], string> = {
  asr_quota_exceeded: "语音识别服务余额不足，请充值后重新转录",
  asr_auth_failed: "语音识别的 Key 无效或已过期，请在设置里更新后重新转录",
};

/**
 * Remembers how a slot's call went: refused for its account (`asr_quota_exceeded`,
 * `asr_auth_failed`) is kept, together with which saving of the slot it was; anything else, a
 * success included, forgets what was kept.
 */
function noteSlotOutcome(ctx: JobContext, row: ProviderRow, error: unknown) {
  const { asrRefusals, job } = ctx;
  const slot = row.slot as AsrSlot;
  const slotSavedAt = row.updatedAt.getTime();
  const code =
    error instanceof JobFailure &&
    (error.code === "asr_quota_exceeded" || error.code === "asr_auth_failed")
      ? error.code
      : null;
  // What the settings page shows for the slot: refused for its account, or working again. Other
  // trouble (a timeout, a broken answer) says nothing about the account and changes neither.
  if (code !== null || error === null) {
    const detail = code === null ? null : ((error as JobFailure).detail ?? REFUSED_DETAIL[code]);
    noteSlotRefusal(ctx.db, job.userId, row, detail, ctx.now());
  }
  const mine = asrRefusals.get(job.userId);
  if (code === null) {
    mine?.delete(slot);
    return;
  }
  const detail = error instanceof JobFailure ? error.detail : null;
  const refusal = { code, detail, slotSavedAt, at: ctx.now() };
  if (mine) mine.set(slot, refusal);
  else asrRefusals.set(job.userId, new Map([[slot, refusal]]));
}

/**
 * The failure for a transcription that was queued before every recognizer its owner has set up
 * last refused for its account, each as it is saved now: trying it would only fetch the media
 * (hundreds of megabytes for a lesson) to be refused again. The code is the one the last slot
 * tried gave; the detail is every slot's own reason, in the order they are tried. A slot saved again since, a slot added, or a transcription asked for after the
 * refusals (重新转录 once the account is topped up) is tried as usual. Only the job's owner's
 * slots and refusals are looked at.
 */
function refusedEverywhere(ctx: JobContext): JobFailure | null {
  const { db, job } = ctx;
  const mine = ctx.asrRefusals.get(job.userId);
  if (!mine) return null;
  let code: AsrRefusal["code"] | null = null;
  const details: string[] = [];
  for (const slot of ASR_SLOTS) {
    const row = providerRow(db, job.userId, slot);
    if (!row) continue;
    const refusal = mine.get(slot);
    if (
      !refusal ||
      refusal.slotSavedAt !== row.updatedAt.getTime() ||
      refusal.at <= job.createdAt.getTime()
    ) {
      return null;
    }
    code = refusal.code;
    details.push(refusal.detail ?? REFUSED_DETAIL[refusal.code]);
  }
  return code === null ? null : new JobFailure(code, details.join("；"));
}

const sameSentence = (a: SegmentInput | undefined, b: SegmentInput) =>
  a !== undefined && a.startMs === b.startMs && a.endMs === b.endMs && a.text === b.text;

/**
 * Saves the text the recognizers hand over while they work (`PartialText`), for the owner to read
 * in the meantime: at most once every `soFarEveryMs`, the newest hand-over each time, and of it
 * only the sentences not saved before, cleaned as a transcript's are. `restart` empties whatever
 * was there before: for the first recognizer, and for one that starts from nothing. A recognizer
 * that takes over what the one before left goes on with the same text, which only ever grows.
 *
 * The text shown must never contradict itself, whatever the recognizer does: a hand-over that does
 * not begin with what was saved, or that goes back in time, ends the saving until the next
 * `restart`, as does the database refusing an append (the job is no longer ours). What is there
 * then stays as it is until the job's outcome removes it. None of this ever fails the
 * transcription.
 */
function textSoFarWriter(ctx: JobContext) {
  const { db, job, settings } = ctx;
  let run: number | null = null;
  /** How many sentences of the recognizer's list are dealt with, and the last of them. */
  let taken = 0;
  let last: SegmentInput | null = null;
  /** How many are stored: fewer than `taken` when blank ones were dropped. */
  let stored = 0;
  let open = true;

  const save = (sentences: readonly SegmentInput[]): void => {
    if (!open) return;
    run ??= beginTextSoFar(db, job.id, settings.workerId);
    const edge = last;
    const continues =
      sentences.length >= taken && (edge === null || sameSentence(sentences[taken - 1], edge));
    const fresh = continues ? normalizeSegments(sentences.slice(taken)) : [];
    const inOrder = edge === null || fresh.every((s) => s.startMs >= edge.startMs);
    const at = { jobId: job.id, workerId: settings.workerId, run: run ?? 0, from: stored };
    // No number to write under means the job is not ours (any more).
    open =
      run !== null &&
      continues &&
      inOrder &&
      (fresh.length === 0 || appendTextSoFar(db, at, fresh));
    if (!open) return;
    taken = sentences.length;
    last = sentences.at(-1) ?? last;
    stored += fresh.length;
  };
  const saved = latestEvery<readonly SegmentInput[]>(settings.soFarEveryMs, (sentences) => {
    try {
      save(sentences);
    } catch {
      // A busy database: the next save does what this one could not.
    }
  });
  return {
    /**
     * What one recognizer hands its text over through, for as long as its call lasts: once
     * `close`d, whatever it still hands over (a callback that fires late) is dropped.
     */
    hand: () => {
      let closed = false;
      return {
        take: (sentences: readonly SegmentInput[]) => {
          if (!closed) saved.push(sentences);
        },
        close: () => {
          closed = true;
        },
      };
    },
    /**
     * For a recognizer that starts from nothing: what an earlier one (or an earlier attempt at
     * the job) got to goes, and the text starts over. One that takes over from where the last one
     * stopped short goes on with the same text instead.
     */
    restart: () => {
      run = null;
      taken = 0;
      last = null;
      stored = 0;
      open = true;
      // Nothing handed over yet: this only empties what was there.
      saved.push([]);
    },
    stop: saved.stop,
  };
}

/**
 * The log line for a recognizer that failed: the job, the slot and its engine, the failure's code
 * and its detail (written by the adapters to be shown to the owner: never a key, link or provider
 * body; the key is cut out once more by `redactKey`). Anything that is not a `JobFailure` is a
 * bug, logged by its name only, since its message may hold a path or a link.
 */
function slotFailedLine(
  jobId: string,
  slot: string,
  engine: string,
  error: unknown,
  next: string | null,
): string {
  const why =
    error instanceof JobFailure
      ? `${error.code}${error.detail ? `: ${error.detail.replace(/\s+/g, " ").slice(0, 200)}` : ""}`
      : `internal (${(error as Error)?.name ?? "error"})`;
  return `job ${jobId}: ${slot} ${engine} failed, ${why}${next ? `; trying ${next}` : ""}`;
}

/**
 * How many sentences of the earlier transcript lie where the new one has nothing (`gaps`), going
 * by where the middle of each falls. A transcription asked for again must not trade them for
 * nothing; where the earlier one had no text either (music, or the same stretch missing), the new
 * one gives nothing up.
 */
export function sentencesGivenUp(earlier: readonly Segment[], gaps: readonly AudioSpan[]): number {
  return earlier.filter((sentence) => {
    const middle = (sentence.startMs + sentence.endMs) / 2;
    return gaps.some((gap) => gap.startMs <= middle && middle < gap.endMs);
  }).length;
}

/** What of `spans` lies outside every one of `cut`. */
function outside(spans: readonly AudioSpan[], cut: readonly AudioSpan[]): AudioSpan[] {
  return spans.flatMap((span) =>
    cut.reduce<AudioSpan[]>(
      (left, c) =>
        left.flatMap((part) =>
          c.endMs <= part.startMs || c.startMs >= part.endMs
            ? [part]
            : [
                ...(c.startMs > part.startMs ? [{ startMs: part.startMs, endMs: c.startMs }] : []),
                ...(c.endMs < part.endMs ? [{ startMs: c.endMs, endMs: part.endMs }] : []),
              ],
        ),
      [{ startMs: span.startMs, endMs: span.endMs }],
    ),
  );
}

/** Stretches for people to read: the first few, then how many more. */
function stretches(spans: readonly AudioSpan[]): string {
  const shown = spans
    .slice(0, 3)
    .map((span) => `${formatTimestamp(span.startMs)}–${formatTimestamp(span.endMs)}`);
  return spans.length > 3 ? `${shown.join("、")} 等 ${spans.length} 段` : shown.join("、");
}

/**
 * The speech as the transcript keeps it, with why the backup was used when it was. `reasons` are
 * why each slot before the one that made it was left. When a recognizer took over only part of
 * the audio (`tookOver`), that says which part; `whole` is a backup that started from nothing.
 * `voicesAsked`: a slot before it was to tell voices apart, which a backup that started over
 * without them did not do.
 */
function asSpeech(
  speech: Recognized,
  reasons: readonly string[],
  whole: boolean,
  voicesAsked = false,
): Speech {
  const { tookOver, ...rest } = speech;
  let backupBecause: string | undefined;
  if (reasons.length > 0 && whole) backupBecause = reasons.join("；");
  else if (reasons.length > 0 && tookOver) {
    // Only what the backup did, and why it was asked: nothing about the rest, which may have
    // gaps of its own (listed with the transcript).
    const parts: string[] = [];
    if (tookOver.spans.length > 0 && !tookOver.all) {
      parts.push(`${stretches(tookOver.spans)}（${reasons[0]}）`);
    } else if (!tookOver.all) {
      parts.push(reasons[0] ?? "");
    }
    // Where the backup was asked and came back without text too: it was used there all the same.
    if (tookOver.emptied?.length) {
      parts.push(`${stretches(tookOver.emptied)} 兜底那家也没听出文字`);
    }
    // What is still missing beyond that, when the backup stopped short itself (欠费, say).
    const unfilled = outside(rest.gaps ?? [], tookOver.emptied ?? []);
    if (unfilled.length > 0 && reasons.length > 1) {
      parts.push(`${stretches(unfilled)} 兜底那家没补上：${reasons[1]}`);
    }
    backupBecause = tookOver.all && parts.length === 0 ? reasons.join("；") : parts.join("；");
  }
  const voiceless =
    voicesAsked &&
    whole &&
    rest.speakers === undefined &&
    rest.speakersMissing === undefined &&
    !rest.segments.some((segment) => segment.speaker !== undefined);
  return {
    ...rest,
    ...(backupBecause === undefined ? {} : { backupBecause }),
    ...(voiceless ? { speakersMissing: BACKUP_WITHOUT_VOICES } : {}),
  };
}

/**
 * `asr_primary`, then `asr_backup` if the primary fails (or is not set). Each slot's key is
 * decrypted for its own call only. A recognizer that stops short with part of the audio done
 * (`UnfinishedRecognition`) hands that part on: the backup recognises only what is left, the text
 * so far goes on growing from where it was, and with no backup to go on the part that was done is
 * settled into the transcript when that is acceptable (`Unfinished.settle`). Only a recognizer
 * that starts from nothing starts the text so far over. A slot that fails leaves one log line
 * (`slotFailedLine`), whether or not another is tried: the job keeps only the last failure.
 */
async function recognizeSpeech(
  ctx: JobContext,
  audio: { path: string; durationMs: number; speakers?: boolean },
): Promise<Speech> {
  const { db, box, job } = ctx;
  // What is thrown if the slots were emptied while the media was being fetched.
  let failure: unknown = noRecognizer();
  // Each slot's own reason, so a failure after the backup also says why the primary was left.
  const reasons: string[] = [];
  const log = (line: string) => ctx.log(`job ${job.id}: ${line}`);
  const soFar = textSoFarWriter(ctx);
  // What the recognizer before left for the next one to finish.
  let unfinished: Unfinished | null = null;
  // Whether a slot already tried was to tell voices apart.
  let voicesAsked = false;
  // Which savings were tried, by what identifies one wherever it is now: 调换先后 or deleting
  // 先用 while this runs moves settings between the slots, and a setting is tried once, the
  // other one still gets its turn.
  const tried = new Set<string>();
  // Everything that travels with a setting when it moves (not its slot, not its sealed key, which
  // is sealed again for the slot it lands on). Two settings alike in all of it are one to try.
  const savingOf = (row: ProviderRow) =>
    JSON.stringify([row.provider, row.baseUrl, row.model, row.keyHint, row.updatedAt.getTime()]);
  /** The first setting in slot order not tried yet, read now. */
  const untried = () =>
    ASR_SLOTS.map((slot) => providerRow(db, job.userId, slot)).find(
      (row): row is ProviderRow => row !== undefined && !tried.has(savingOf(row)),
    ) ?? null;
  try {
    // One turn more than there are slots: a 先用 saved again while this runs is a new setting to
    // try, and the 兜底 still gets its turn after it.
    const turns = ASR_SLOTS.length + 1;
    for (let turn = 0; turn < turns; turn++) {
      const row = untried();
      if (row === null) break;
      tried.add(savingOf(row));
      const { slot } = row;
      // The key of the row just read, opened on the slot it was read from.
      const credentials = credentialsOf(box, row);
      const handedOn: Unfinished | null = unfinished;
      unfinished = null;
      if (handedOn === null) soFar.restart();
      const hand = soFar.hand();
      try {
        // Who speaks when is a second paid pass: only where the person turned it on for this
        // slot, and never for audio known to hold one voice.
        const speakers = audio.speakers !== false && row.speakers;
        const asked = voicesAsked;
        voicesAsked ||= speakers;
        const speech = await ctx.platforms.transcribe(
          { ...audio, speakers },
          credentials,
          ctx.signal,
          (p) => ctx.progress("transcribing", p),
          hand.take,
          {
            ...(handedOn === null ? {} : { unfinished: handedOn }),
            // Another setting not tried yet is who may take over when this provider looks down.
            handOver: turn + 1 < turns && untried() !== null,
            log,
          },
        );
        noteSlotOutcome(ctx, row, null);
        return asSpeech(speech, reasons, handedOn === null, asked);
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        unfinished = error instanceof UnfinishedRecognition ? error.unfinished : null;
        failure = redactKey(error, credentials);
        noteSlotOutcome(ctx, row, failure);
        reasons.push(
          failure instanceof JobFailure
            ? (failure.detail ?? describeJobError(failure.code))
            : describeJobError("internal"),
        );
        const next = untried()?.slot ?? null;
        const engine = `${credentials.provider}/${credentials.model}`;
        ctx.log(slotFailedLine(job.id, slot, engine, failure, next));
      } finally {
        hand.close();
      }
    }
    if (unfinished !== null) {
      // No recognizer left: what came back may still make the transcript, its gaps marked.
      const left: Unfinished = unfinished;
      unfinished = null;
      try {
        return asSpeech(left.settle(), reasons, false);
      } catch (error) {
        failure = error;
      }
    }
  } finally {
    unfinished?.cancel();
    soFar.stop();
  }
  if (failure instanceof JobFailure && reasons.length > 1) {
    throw new JobFailure(failure.code, reasons.join("；"));
  }
  throw failure;
}

/**
 * Audio that was fetched from a platform for a transcription that then did not come about
 * (recognition failed, the job ran out of time or was handed back): moved to `sources/<videoId>/`,
 * where an original waits for another try, so that the next attempt reads it instead of going to
 * the platform again. From there it is used, counted and cleaned up like any original. A video
 * deleted meanwhile keeps nothing. Never throws: the failure in hand is what the job reports.
 */
function keepForRetry(ctx: JobContext, videoId: string, audioPath: string): void {
  try {
    if (!existsSync(audioPath) || !videoById(ctx.db, videoId)) return;
    const dir = join(ctx.paths.sources, videoId);
    mkdirSync(dir, { recursive: true });
    const target = join(dir, basename(audioPath));
    try {
      renameSync(audioPath, target);
    } catch {
      copyFileSync(audioPath, target);
    }
  } catch {
    // The disk or the database would not have it: the next attempt fetches again.
  }
}

/**
 * Moves the job's audio into `media/<videoId>/`. Transcribing again from the kept audio replaces
 * it with the new copy only now, after everything that reads the input is done; when the audio is
 * the kept file itself, it stays where it is.
 */
function keepAudio(ctx: JobContext, videoId: string, audioPath: string) {
  const dir = join(ctx.paths.media, videoId);
  mkdirSync(dir, { recursive: true });
  const name = `audio${extname(audioPath).toLowerCase() || ".bin"}`;
  const target = join(dir, name);
  if (audioPath !== target) {
    try {
      renameSync(audioPath, target);
    } catch {
      copyFileSync(audioPath, target);
    }
  }
  return { name, path: join(videoId, name), bytes: statSync(target).size, mime: audioMime(name) };
}

/**
 * The video's cover, as soon as its media is in: the platform's or the page's cover when there is
 * one (it is the picture people know the video by), else what the media itself carries (a frame,
 * embedded artwork). Never fails the transcription; only the job's own abort passes through.
 */
async function keepCover(ctx: JobContext, video: VideoRow, fetched: FetchedMedia): Promise<void> {
  const source = fetched.coverUrl ?? video.coverSource;
  try {
    if (source) {
      try {
        const file = await ctx.platforms.fetchCover(source, join(ctx.workDir, "cover"), ctx.signal);
        saveCover(ctx.db, ctx.paths, video.id, file, source, ctx.now());
        return;
      } catch (error) {
        if (ctx.signal.aborted || !fetched.coverPath) throw error;
      }
    }
    if (fetched.coverPath)
      saveCover(ctx.db, ctx.paths, video.id, fetched.coverPath, null, ctx.now());
  } catch (error) {
    if (ctx.signal.aborted) throw error;
  }
}

/** What a stored transcript is described by, apart from its segments. */
type TranscriptHead = {
  origin: TranscriptOrigin;
  engine: string | null;
  backupBecause: string | null;
  gaps: AudioSpan[] | null;
  speakersMissing: string | null;
  language: string | null;
};

/**
 * Speakers that arrive after the text was stored as `revision`: the same transcript is stored
 * again with every segment's speaker, which bumps the revision and has the notes rewritten by the
 * usual rules (edited ones are only marked stale). One voice, a failed pass or a worker that is
 * stopping change nothing but the "still being told apart" mark, and leave why in its place
 * (`speakersMissing`). A transcript that has moved on in the meantime (transcribed again,
 * deleted) is left alone.
 */
async function addSpeakers(
  ctx: Pick<JobContext, "db" | "now" | "log">,
  video: VideoRow,
  revision: number,
  head: TranscriptHead,
  speakers: SpeakersLater,
  signal: AbortSignal,
): Promise<void> {
  const waitingSince = performance.now();
  const stop = () => speakers.cancel();
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  let found: SegmentInput[] | null;
  try {
    found = await speakers.ready;
  } finally {
    signal.removeEventListener("abort", stop);
  }
  const segments = found === null ? [] : normalizeSegments(found);
  // Why there are none, for the person who asked for them: called off only when the worker stops.
  const missing =
    segments.length > 0
      ? null
      : signal.aborted
        ? VOICES_INTERRUPTED
        : (speakers.missing?.() ?? null);
  const at = ctx.now();
  const outcome = ctx.db.transaction(
    (tx) => {
      const current = findTranscript(tx, video.id);
      if (!current || current.revision !== revision) return "the transcript has moved on";
      if (segments.length === 0) {
        settleSpeakers(tx, video.id, revision, missing);
        return signal.aborted ? "called off" : "nothing to add";
      }
      recordTranscript(tx, video, { ...head, segments, speakersMissing: null }, at);
      return `added to ${segments.length} segments`;
    },
    { behavior: "immediate" },
  );
  const waited = ((performance.now() - waitingSince) / 1000).toFixed(1);
  ctx.log(`speakers for video ${video.id}: ${outcome}, ${waited}s after the text`);
}

/**
 * A file of another video's, linked (or copied) under this one: the same bytes on disk without
 * taking the space twice. False when it could not be: the copy then goes without it.
 */
function linkFile(from: string, to: string): boolean {
  try {
    mkdirSync(dirname(to), { recursive: true });
    rmSync(to, { force: true });
    try {
      linkSync(from, to);
    } catch {
      copyFileSync(from, to);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Stores what someone else here already has for the same public video (see `findSharedTranscript`)
 * as this video's transcript, with the source's title, length and series, the cover and the audio
 * for the player, and the AI's notes when they came with it (else notes are queued as usual).
 */
function copyShared(ctx: JobContext, video: VideoRow, shared: SharedTranscript): string {
  const { db, job, settings, paths } = ctx;
  const at = ctx.now();
  const cover =
    shared.hasCover && linkFile(coverFile(paths, shared.from), coverFile(paths, video.id));
  const audio =
    shared.audio !== null &&
    linkFile(
      join(paths.media, shared.audio.path),
      join(paths.media, video.id, basename(shared.audio.path)),
    )
      ? shared.audio
      : null;
  const stored = db.transaction(
    (tx) => {
      if (!finishJob(tx, job.id, settings.workerId, { state: "succeeded" }, at))
        throw new LeaseLost();
      const recorded = recordSharedTranscript(tx, video, shared, at);
      updateVideo(tx, video.id, {
        ...(shared.durationMs !== null ? { durationMs: shared.durationMs } : {}),
        language: shared.language ?? video.language,
        ...(shared.title && !video.titleEdited ? { title: shared.title } : {}),
        ...(cover ? { coverAt: new Date(at), coverSource: shared.coverSource } : {}),
        updatedAt: new Date(at),
      });
      if (audio) {
        saveMediaFile(tx, {
          videoId: video.id,
          path: join(video.id, basename(audio.path)),
          mime: audio.mime,
          bytes: audio.bytes,
          expiresAt: new Date(at + (mediaRetentionMs(tx) ?? KEPT_FOR_GOOD_MS)),
          createdAt: new Date(at),
        });
      }
      if (shared.series) {
        placeInSeries(tx, {
          userId: video.userId,
          platform: video.platform,
          key: shared.series.key,
          title: shared.series.title,
          total: shared.series.total,
          url: shared.series.url,
          index: shared.series.index,
          videoId: video.id,
          at,
        });
      }
      return recorded;
    },
    { behavior: "immediate" },
  );
  return (
    `copied from the library, ${shared.segments.length} segments, notes ${stored.notes}` +
    `${audio ? ", audio" : ""}${cover ? ", cover" : ""}`
  );
}

/**
 * fetch → platform subtitles or ASR → store transcript (revision + 1) → queue notes if the owner
 * has an LLM → keep the audio for the player until it expires. The cover is fetched beside
 * recognition, and speakers that are not in when the text is are added afterwards (`addSpeakers`):
 * neither holds the text back. Returns where the time went, for the log.
 *
 * While speech is recognised, what has been recognised so far is saved for the owner to read
 * (`textSoFarWriter`). That text is not the transcript and does not outlive the attempt: recording
 * the job's outcome, whichever it is, removes it in the same transaction (the database sees to
 * that: see `transcriptSoFar` in the schema).
 */
export async function runTranscribe(ctx: JobContext): Promise<string> {
  const { db, job } = ctx;
  const video = videoById(db, job.videoId);
  if (!video) throw new JobFailure("canceled", "视频已被删除");
  // Asked before anything is fetched. Every transcription needs a recognizer: no source hands
  // over subtitles today (the ones the extension reads are stored without a job). Finding out
  // only after the download would waste it, and for Douyin one of the day's few requests.
  if (!ASR_SLOTS.some((slot) => providerRow(db, job.userId, slot) !== undefined)) {
    throw noRecognizer();
  }
  // A public video someone else here has already transcribed: copied, nothing fetched or paid
  // for. Only the first time: "transcribe again" asks for a recognition of its own.
  if (!findTranscript(db, video.id)) {
    const shared = findSharedTranscript(db, video);
    if (shared) return copyShared(ctx, video, shared);
  }
  const refused = refusedEverywhere(ctx);
  if (refused) throw refused;
  const input = mediaInput(db, video, ctx.paths, mediaRetentionMs(db), ctx.now());

  const startedAt = performance.now();
  ctx.progress("fetching", 0);
  const fetched = await ctx.platforms.fetchMedia(input, ctx.workDir, ctx.signal, (p) =>
    ctx.progress("fetching", p),
  );
  try {
    return await transcribeFetched(ctx, video, fetched, startedAt);
  } catch (error) {
    // A file the server already held is still where it was; what came from the platform is not
    // thrown away with the job's scratch space.
    if (input.kind === "source") keepForRetry(ctx, video.id, fetched.audioPath);
    throw error;
  }
}

/** Everything after the fetch (see `runTranscribe`). */
async function transcribeFetched(
  ctx: JobContext,
  video: VideoRow,
  fetched: FetchedMedia,
  startedAt: number,
): Promise<string> {
  const { db, job, settings } = ctx;
  if (fetched.durationMs > settings.maxDurationMs) {
    throw new JobFailure(
      "media_too_long",
      `视频长 ${Math.round(fetched.durationMs / 60_000)} 分钟，超过 ${Math.round(settings.maxDurationMs / 60_000)} 分钟上限`,
    );
  }
  // Known as soon as the media is fetched, so the library shows the real title and length
  // even if recognition fails afterwards.
  updateVideo(db, video.id, {
    durationMs: fetched.durationMs,
    ...(fetched.title && !video.titleEdited ? { title: fetched.title.slice(0, 200) } : {}),
    updatedAt: new Date(ctx.now()),
  });
  // The source said which series it is a part of (a Bilibili video's parts): it goes there now,
  // so the library keeps it with the others even if recognition fails afterwards.
  if (fetched.series) {
    const { key, title, index, total, url } = fetched.series;
    placeInSeries(db, {
      userId: video.userId,
      platform: video.platform,
      key,
      title,
      index,
      total,
      url,
      videoId: video.id,
      at: ctx.now(),
    });
  }
  const fetchedAt = performance.now();
  const cover = keepCover(ctx, video, fetched);
  // Awaited below on every path; this only keeps an early rejection from going unhandled.
  cover.catch(() => {});

  let result: Speech & { origin: TranscriptOrigin };
  try {
    if (fetched.subtitles && fetched.subtitles.length > 0) {
      result = {
        origin: "platform_subtitles",
        engine: null,
        language: null,
        segments: fetched.subtitles,
      };
    } else {
      ctx.progress("transcribing", 0);
      result = {
        origin: "asr",
        ...(await recognizeSpeech(ctx, {
          path: fetched.audioPath,
          durationMs: fetched.durationMs,
          // A 学丞 lesson is one teacher: telling voices apart would only cost a paid job.
          ...(video.platform === "xuecheng" ? { speakers: false } : {}),
        })),
      };
    }
  } catch (error) {
    await cover.catch(() => {});
    throw error;
  }
  const recognizedAt = performance.now();

  // From here the speakers are someone's to await or to call off: ours until they are handed to
  // `addSpeakers`.
  let speakers = result.speakers ?? null;
  try {
    await cover;
    const segments = normalizeSegments(result.segments);
    if (segments.length === 0) throw new JobFailure("asr_failed", "没有识别出任何文字");
    // Transcribed again with stretches missing where the transcript there has text: that one is
    // kept as it is, and this attempt fails saying why (the video stays readable, `retryFailed`).
    const gaps = result.gaps ?? [];
    if (gaps.length > 0 && findTranscript(db, video.id)) {
      if (sentencesGivenUp(allSegments(db, video.id), gaps) > 0) {
        throw new JobFailure(
          "asr_failed",
          `重新转录有 ${gaps.length} 段没有识别出来（${stretches(gaps)}），原来的转录保留不变`,
        );
      }
    }

    const kept = keepAudio(ctx, video.id, fetched.audioPath);
    const head = {
      origin: result.origin,
      engine: result.engine,
      backupBecause: result.backupBecause ?? null,
      gaps: result.gaps ?? null,
      speakersMissing: result.speakersMissing ?? null,
      language: result.language,
    };
    const at = ctx.now();
    const revision = db.transaction(
      (tx) => {
        if (!finishJob(tx, job.id, settings.workerId, { state: "succeeded" }, at))
          throw new LeaseLost();
        const stored = recordTranscript(
          tx,
          video,
          { ...head, segments, speakersPending: speakers !== null },
          at,
        );
        updateVideo(tx, video.id, {
          durationMs: fetched.durationMs,
          language: result.language ?? video.language,
          ...(fetched.title && !video.titleEdited ? { title: fetched.title.slice(0, 200) } : {}),
          updatedAt: new Date(at),
        });
        saveMediaFile(tx, {
          videoId: video.id,
          path: kept.path,
          mime: kept.mime,
          bytes: kept.bytes,
          // Not read any more (see `mediaExpiry`); far in the future while audio is kept for good.
          expiresAt: new Date(at + (mediaRetentionMs(tx) ?? KEPT_FOR_GOOD_MS)),
          createdAt: new Date(at),
        });
        return stored.revision;
      },
      { behavior: "immediate" },
    );
    if (speakers !== null) {
      const later = speakers;
      speakers = null;
      ctx.afterwards((signal) => addSpeakers(ctx, video, revision, head, later, signal));
    }
    // Transcribed: the original upload or download is no longer needed, nor an earlier copy of
    // the audio under another name; the kept audio is.
    rmSync(join(ctx.paths.sources, video.id), { recursive: true, force: true });
    const dir = join(ctx.paths.media, video.id);
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      if (name !== kept.name) rmSync(join(dir, name), { force: true });
    }
    const secs = (from: number, to: number) => `${((to - from) / 1000).toFixed(1)}s`;
    const how =
      result.origin === "asr" ? `recognize ${secs(fetchedAt, recognizedAt)}` : "platform subtitles";
    return (
      `${(fetched.durationMs / 60_000).toFixed(1)} min, fetch ${secs(startedAt, fetchedAt)}, ` +
      `${how}, ${segments.length} segments${result.speakers ? ", speakers to follow" : ""}`
    );
  } catch (error) {
    speakers?.cancel();
    throw error;
  }
}
