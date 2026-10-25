/** Pure planning of where to cut audio for recognition. */

export type Span = { startMs: number; endMs: number };

/**
 * What `silencedetect` found, by two different questions.
 *
 * What may be left out: only `dead` spans, where there is no sound to speak of (digital silence,
 * an empty stretch of a recording).
 *
 * Where a chunk may be cut: in a `silent` span (the level of an ordinary pause), else a `quiet`
 * one, else a `soft` one — ever looser thresholds for speech over background music. Nothing
 * inside these is ever left out: by its level a pause can as well be someone speaking quietly,
 * or a whole recording made too far from the microphone.
 */
export type Silences = { dead: Span[]; silent: Span[]; quiet: Span[]; soft: Span[] };

/**
 * A piece of audio sent to a recognizer. `speechMs` is how much of it is not dead silence;
 * `soundMs` how much is louder than an ordinary pause (outside every `silent` span), which is
 * what a recognizer saying it hears nobody is weighed against.
 */
export type PlannedChunk = Span & { speechMs: number; soundMs: number };

/** Margin kept around sound when a chunk is trimmed to a dead span, so soft onsets survive. */
const PAD_MS = 150;
/** Cuts never produce a chunk shorter than this, unless the audio itself is shorter. */
const MIN_CHUNK_MS = 1_000;

const SILENCE_START = /silence_start:\s*(-?\d+(?:\.\d+)?)/;
const SILENCE_END = /silence_end:\s*(-?\d+(?:\.\d+)?)/;

/**
 * Reads the log lines of the `silencedetect@<name>` filter instance. A silence still open at the
 * end runs to `durationMs`.
 */
export function parseSilences(log: string, name: string, durationMs: number): Span[] {
  const tag = `silencedetect@${name} `;
  const spans: Span[] = [];
  let open: number | null = null;
  for (const line of log.split("\n")) {
    if (!line.includes(tag)) continue;
    const start = SILENCE_START.exec(line);
    if (start?.[1] !== undefined) {
      open = Math.round(Number(start[1]) * 1000);
      continue;
    }
    const end = SILENCE_END.exec(line);
    if (end?.[1] !== undefined) {
      spans.push({ startMs: open ?? 0, endMs: Math.round(Number(end[1]) * 1000) });
      open = null;
    }
  }
  if (open !== null) spans.push({ startMs: open, endMs: durationMs });
  return spans
    .map((s) => ({ startMs: Math.max(0, s.startMs), endMs: Math.min(durationMs, s.endMs) }))
    .filter((s) => s.endMs > s.startMs)
    .sort((a, b) => a.startMs - b.startMs);
}

function overlap(a: Span, b: Span): number {
  return Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs));
}

/**
 * Where a chunk that starts at `pos` could end inside one kind of span. `late`: in the chunk's
 * second half, in the longest span that reaches into it. `early`: the latest one before that,
 * which leaves a chunk shorter than half the maximum.
 */
type Cuts = { late: number | null; early: number | null };

function cutsIn(spans: readonly Span[], pos: number, maxMs: number): Cuts {
  const earliest = pos + MIN_CHUNK_MS;
  const half = pos + maxMs / 2;
  const limit = pos + maxMs;
  let late: { cut: number; length: number } | null = null;
  let early: number | null = null;
  for (const span of spans) {
    const from = Math.max(span.startMs, earliest);
    const to = Math.min(span.endMs, limit);
    if (to <= from) continue;
    if (to <= half) {
      early = Math.max(early ?? 0, Math.round((from + to) / 2));
    } else if (late === null || to - from >= late.length) {
      late = { cut: Math.round((Math.max(from, half) + to) / 2), length: to - from };
    }
  }
  return { late: late?.cut ?? null, early };
}

/**
 * Where a chunk that starts at `pos` ends. In its second half whenever any kind of cut point is
 * there: a real pause, else a quiet moment, else a soft one. Only without one does it end early
 * (again a pause before a quiet or a soft moment), and with no cut point at all at `maxMs` sharp,
 * which may split a word. So a pause a few seconds in does not make a chunk of a few seconds
 * while a later moment would do.
 */
function cutAfter(silences: Silences, pos: number, maxMs: number): number {
  const early: (number | null)[] = [];
  for (const kind of [silences.silent, silences.quiet, silences.soft]) {
    const cuts = cutsIn(kind, pos, maxMs);
    if (cuts.late !== null) return cuts.late;
    early.push(cuts.early);
  }
  return early.find((cut) => cut !== null) ?? pos + maxMs;
}

/**
 * Splits `[0, durationMs]` into chunks of at most `maxMs`, cut where `cutAfter` says. Dead
 * silence at a chunk's start and end is trimmed (keeping `PAD_MS`) and chunks that are dead
 * throughout are dropped. Every millisecond outside a dead span lands in exactly one chunk:
 * whatever might be speech is sent, and a chunk of room tone merely comes back without words.
 */
export function planChunks(durationMs: number, silences: Silences, maxMs: number): PlannedChunk[] {
  const { dead } = silences;
  /** Where sound resumes at or after `ms`. */
  const resume = (ms: number) => {
    const silence = dead.find((s) => s.startMs <= ms && ms < s.endMs);
    return silence ? Math.max(ms, silence.endMs - PAD_MS) : ms;
  };

  const spans: Span[] = [];
  let pos = resume(0);
  while (pos < durationMs) {
    if (durationMs - pos <= maxMs) {
      spans.push({ startMs: pos, endMs: durationMs });
      break;
    }
    const cut = cutAfter(silences, pos, maxMs);
    spans.push({ startMs: pos, endMs: cut });
    pos = resume(cut);
  }

  const chunks: PlannedChunk[] = [];
  for (const span of spans) {
    const tail = dead.find((s) => s.startMs < span.endMs && span.endMs <= s.endMs);
    const endMs = tail
      ? Math.max(span.startMs, Math.min(span.endMs, tail.startMs + PAD_MS))
      : span.endMs;
    const trimmed = { startMs: span.startMs, endMs };
    const outside = (spans: readonly Span[]) =>
      endMs - span.startMs - spans.reduce((sum, s) => sum + overlap(s, trimmed), 0);
    const speechMs = outside(dead);
    if (speechMs > 0) chunks.push({ ...trimmed, speechMs, soundMs: outside(silences.silent) });
  }
  return chunks;
}

/**
 * `planChunks` for one stretch of the audio (a chunk planned for a recognizer that takes longer
 * ones, now to go to one that takes shorter): the same cuts and trims, as if the stretch were the
 * whole audio, at its own place in time. Covers the same sound the stretch does.
 */
export function planWithin(span: Span, silences: Silences, maxMs: number): PlannedChunk[] {
  const length = span.endMs - span.startMs;
  const local = (spans: readonly Span[]) =>
    spans
      .map((s) => ({
        startMs: Math.max(0, s.startMs - span.startMs),
        endMs: Math.min(length, s.endMs - span.startMs),
      }))
      .filter((s) => s.endMs > s.startMs);
  const within: Silences = {
    dead: local(silences.dead),
    silent: local(silences.silent),
    quiet: local(silences.quiet),
    soft: local(silences.soft),
  };
  return planChunks(length, within, maxMs).map((chunk) => ({
    ...chunk,
    startMs: chunk.startMs + span.startMs,
    endMs: chunk.endMs + span.startMs,
  }));
}
