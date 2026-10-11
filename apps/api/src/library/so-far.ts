import type { TextSoFar } from "@verbatim/contract";
import { DomainError } from "@verbatim/core";
import { type Db, findTranscript, findVideo, readTextSoFar } from "@verbatim/db";

/**
 * Sentences in one answer at most: more than the longest video allowed holds, so a page opened
 * late catches up in one request; a text longer still is read on over the next ones.
 */
const SENTENCES_PER_ANSWER = 10_000;

/**
 * What the person's video has had recognised so far, after the position they hold (`TextSoFar`
 * in the contract). Someone else's video is `not_found`, exactly like a missing one; a video of
 * theirs that is not being transcribed has nothing, which is an answer and not an error.
 */
export function textSoFar(db: Db, userId: string, id: string, after: number): TextSoFar {
  const video = findVideo(db, userId, id);
  if (!video) throw new DomainError("not_found", "视频不存在");
  // In this order: the text ends in the same transaction that stores the transcript, so once it
  // reads as empty for that reason, the transcript is there to be seen. The other way round, an
  // answer could say "no text, no transcript" at the very moment the transcript arrives.
  const text = readTextSoFar(db, userId, video.id, after, SENTENCES_PER_ANSWER);
  return {
    ...text,
    durationMs: video.durationMs,
    transcriptRevision: findTranscript(db, video.id)?.revision ?? null,
  };
}
