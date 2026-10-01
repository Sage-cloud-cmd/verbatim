import type { SegmentInput } from "@verbatim/contract";

const SENTENCE_PUNCTUATION = "，。！？；,.!?;";

/** Longest sentence kept together when a speaker never pauses for punctuation. */
const MAX_SENTENCE_CHARS = 1_000;

/**
 * Whether `text` ends a sentence. A lone `.` followed by a lower-case letter or digit is part
 * of an abbreviation, a version number or a domain name, not a sentence end.
 */
export function isSentenceBoundary(text: string, nextText: string): boolean {
  const marks = new Set([...text].filter((char) => SENTENCE_PUNCTUATION.includes(char)));
  if (marks.size === 0) return false;
  const next = nextText.trimStart().at(0) ?? "";
  return !(marks.size === 1 && marks.has(".") && /^[a-z0-9]$/.test(next));
}

/**
 * A recognised word with absolute times. `speaker` is set on every word or on none: only when
 * speakers were told apart (see `assignSpeakers`).
 */
export type Word = {
  startMs: number;
  endMs: number;
  text: string;
  punctuation: string;
  speaker?: number;
};

function segment(startMs: number, endMs: number, text: string, speaker?: number): SegmentInput {
  return speaker === undefined ? { startMs, endMs, text } : { startMs, endMs, text, speaker };
}

/**
 * Joins timed words into sentences at punctuation and wherever the speaker changes. A sentence
 * whose words have no duration (clamped to a chunk's end) waits for the next word, and belongs to
 * whoever says the word that ends it; a zero-length tail joins the sentence before it when the
 * same speaker said both. Text is never dropped.
 */
export function sentencesFromWords(words: readonly Word[]): SegmentInput[] {
  const segments: SegmentInput[] = [];
  let buffer: Word[] = [];
  let length = 0;
  const body = (list: readonly Word[]) => list.map((w) => w.text + w.punctuation).join("");
  words.forEach((word, index) => {
    buffer.push(word);
    length += word.text.length + word.punctuation.length;
    const last = index === words.length - 1;
    const nextWord = words[index + 1];
    const boundary =
      isSentenceBoundary(word.text + word.punctuation, nextWord?.text ?? "") ||
      length >= MAX_SENTENCE_CHARS ||
      (nextWord !== undefined && nextWord.speaker !== word.speaker);
    if (!boundary && !last) return;
    const text = body(buffer).trim();
    const first = buffer[0] ?? word;
    if (text === "") {
      buffer = [];
      length = 0;
    } else if (word.endMs > first.startMs) {
      segments.push(segment(first.startMs, word.endMs, text, word.speaker));
      buffer = [];
      length = 0;
    } else if (last) {
      const previous = segments.at(-1);
      if (previous && first.startMs >= previous.endMs && previous.speaker === word.speaker) {
        previous.text = `${previous.text}${body(buffer)}`.trim();
        previous.endMs = Math.max(previous.endMs, word.endMs);
      } else {
        const endMs = Math.max(first.startMs, word.endMs);
        segments.push(segment(first.startMs, endMs, text, word.speaker));
      }
      buffer = [];
    }
  });
  return segments;
}

/**
 * Splits plain text from a recognizer that returns no timestamps into sentences, and shares the
 * chunk's time between them in proportion to their non-whitespace characters.
 */
export function splitTimedText(text: string, startMs: number, endMs: number): SegmentInput[] {
  const chars = [...text];
  const pieces: string[] = [];
  let buffer = "";
  chars.forEach((char, index) => {
    buffer += char;
    const last = index === chars.length - 1;
    if (last || isSentenceBoundary(char, chars.slice(index + 1, index + 9).join(""))) {
      const piece = buffer.trim();
      if (piece !== "") pieces.push(piece);
      buffer = "";
    }
  });
  const weights = pieces.map((piece) => piece.replace(/\s+/g, "").length);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const span = Math.max(0, endMs - startMs);
  const segments: SegmentInput[] = [];
  let before = 0;
  pieces.forEach((piece, index) => {
    const from = startMs + Math.round((span * before) / total);
    before += weights[index] ?? 0;
    const to = startMs + Math.round((span * before) / total); // the last one lands on endMs
    segments.push({ startMs: from, endMs: Math.max(from, to), text: piece });
  });
  return segments;
}
