/** Pure planning of where to cut audio for recognition. */

export type Span = { startMs: number; endMs: number };

/**
 * What `silencedetect` found. `silent`: real pauses, skipped when chunks are cut. `quiet` and then
 * `soft`: ever looser thresholds, used only as cut points when a stretch has no real pause (speech
 * over background music); nothing inside a quiet or soft span is ever skipped.
 */
export type Silences = { silent: Span[]; quiet: Span[]; soft: Span[] };

/** A piece of audio sent to a recognizer. `speechMs` excludes the silence inside it. */
export type PlannedChunk = Span & { speechMs: number };

/** Margin kept around speech when a chunk is trimmed to a silence, so soft onsets survive. */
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
 * Where to end a chunk that starts at `pos`: in the longest candidate span of the chunk's
 * second half, else the latest one, else null.
 */
function cutIn(spans: readonly Span[], pos: number, maxMs: number): number | null {
  const earliest = pos + MIN_CHUNK_MS;
  const limit = pos + maxMs;
  let best: { cut: number; length: number } | null = null;
  let latest: number | null = null;
  for (const span of spans) {
    const from = Math.max(span.startMs, earliest);
    const to = Math.min(span.endMs, limit);
    if (to <= from) continue;
    const cut = Math.round((from + to) / 2);
    latest = Math.max(latest ?? cut, cut);
    if (cut >= pos + maxMs / 2 && (best === null || to - from >= best.length)) {
      best = { cut, length: to - from };
    }
  }
  return best?.cut ?? latest;
}

/**
 * Splits `[0, durationMs]` into chunks of at most `maxMs`, cutting in a real pause when the
 * stretch has one, else in a quiet moment, else in a soft one, else at `maxMs` sharp (which may
 * split a word). Leading and trailing silence is trimmed (keeping `PAD_MS`) and chunks that are
 * silent throughout are dropped. Every millisecond outside a silence lands in exactly one chunk.
 */
export function planChunks(durationMs: number, silences: Silences, maxMs: number): PlannedChunk[] {
  const { silent } = silences;
  /** Where speech resumes at or after `ms`. */
  const resume = (ms: number) => {
    const silence = silent.find((s) => s.startMs <= ms && ms < s.endMs);
    return silence ? Math.max(ms, silence.endMs - PAD_MS) : ms;
  };

  const spans: Span[] = [];
  let pos = resume(0);
  while (pos < durationMs) {
    if (durationMs - pos <= maxMs) {
      spans.push({ startMs: pos, endMs: durationMs });
      break;
    }
    const cut =
      cutIn(silent, pos, maxMs) ??
      cutIn(silences.quiet, pos, maxMs) ??
      cutIn(silences.soft, pos, maxMs) ??
      pos + maxMs;
    spans.push({ startMs: pos, endMs: cut });
    pos = resume(cut);
  }

  const chunks: PlannedChunk[] = [];
  for (const span of spans) {
    const tail = silent.find((s) => s.startMs < span.endMs && span.endMs <= s.endMs);
    const endMs = tail
      ? Math.max(span.startMs, Math.min(span.endMs, tail.startMs + PAD_MS))
      : span.endMs;
    const trimmed = { startMs: span.startMs, endMs };
    const speechMs = endMs - span.startMs - silent.reduce((sum, s) => sum + overlap(s, trimmed), 0);
    if (speechMs > 0) chunks.push({ ...trimmed, speechMs });
  }
  return chunks;
}
