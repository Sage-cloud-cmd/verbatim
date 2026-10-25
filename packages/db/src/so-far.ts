import { randomInt } from "node:crypto";
import type { Segment, SegmentInput } from "@verbatim/contract";
import { and, asc, desc, eq, gte } from "drizzle-orm";
import type { Conn, Db } from "./open";
import { jobs, transcriptSoFar } from "./schema";

// The text a running transcription has recognised so far (the `transcript_so_far` table): written
// by the worker that holds the job, read by the video's owner while they wait. Everything about
// it is here. What makes it safe to show:
//   - It is never a transcript. Search, export and notes never read this table, and the video's
//     transcript state is not derived from it. The MCP tools show it only as what it is: the
//     start of a transcript still being made, labelled partial with how far it reaches.
//   - It only grows, at its end: an append names the attempt it belongs to and the position it
//     continues from, and is refused anywhere else. So there is no hole, no reordering, no
//     rewriting of what was shown, and an attempt that was given up cannot add to its successor.
//   - It dies with its attempt: the database empties it whenever the job changes hands or state
//     (the trigger beside the table), and a new attempt inside the same job empties it first.

/**
 * The row an attempt's text starts from. It holds no sentence: it says which attempt (`run`) the
 * text belongs to before there is any, and sentences are counted on from it (0, 1, …).
 */
const HEAD = -1;

/** Sentences one attempt's text can hold; a position packs the attempt's number above this. */
const ROOM = 2 ** 21;
/** Attempt numbers are drawn from 1 up to this, which keeps every position an exact integer. */
const RUNS = 2 ** 31;

/** Six bound values per row; stay well under SQLite's limit on bound parameters per statement. */
const INSERT_BATCH = 1_000;

/** The job, while `workerId` holds it: the test every write by a worker passes (see `queue.ts`). */
function held(jobId: string, workerId: string) {
  return and(eq(jobs.id, jobId), eq(jobs.state, "running"), eq(jobs.leaseOwner, workerId));
}

/** The end of the job's text: its last sentence, or the head while there is none. */
function lastRow(conn: Conn, jobId: string) {
  return conn
    .select({
      idx: transcriptSoFar.idx,
      run: transcriptSoFar.run,
      endMs: transcriptSoFar.endMs,
    })
    .from(transcriptSoFar)
    .where(eq(transcriptSoFar.jobId, jobId))
    .orderBy(desc(transcriptSoFar.idx))
    .limit(1)
    .get();
}

/**
 * A new attempt at recognising the job's video begins (the first recognizer, or the backup after
 * the primary gave up): the text an earlier attempt of this job left goes, and from now on only
 * this attempt can add to the job's text. Returns the number it writes under, or null when the
 * worker does not hold the job: nothing is touched then.
 */
export function beginTextSoFar(db: Db, jobId: string, workerId: string): number | null {
  return db.transaction(
    (tx) => {
      if (!tx.select({ id: jobs.id }).from(jobs).where(held(jobId, workerId)).get()) return null;
      const run = randomInt(1, RUNS);
      tx.delete(transcriptSoFar).where(eq(transcriptSoFar.jobId, jobId)).run();
      tx.insert(transcriptSoFar)
        .values({ jobId, idx: HEAD, run, startMs: 0, endMs: 0, text: "" })
        .run();
      return run;
    },
    { behavior: "immediate" },
  );
}

/**
 * Adds `sentences` to the end of the job's text so far. `from` is how many sentences attempt
 * `run` has stored already: the new ones go right behind them or not at all. Refused (false,
 * nothing written) when the worker no longer holds the job, when the text is not where the caller
 * believes it is (it is another attempt's now, or of a different length), or when it is full.
 * What is stored already is never touched, so an append costs what it adds.
 */
export function appendTextSoFar(
  db: Db,
  at: { jobId: string; workerId: string; run: number; from: number },
  sentences: readonly SegmentInput[],
): boolean {
  return db.transaction(
    (tx) => {
      if (!tx.select({ id: jobs.id }).from(jobs).where(held(at.jobId, at.workerId)).get()) {
        return false;
      }
      const last = lastRow(tx, at.jobId);
      const continues = last !== undefined && last.run === at.run && last.idx + 1 === at.from;
      if (!continues || at.from + sentences.length > ROOM) return false;
      const rows = sentences.map((s, i) => ({
        jobId: at.jobId,
        idx: at.from + i,
        run: at.run,
        startMs: Math.round(s.startMs),
        endMs: Math.round(s.endMs),
        text: s.text,
      }));
      for (let i = 0; i < rows.length; i += INSERT_BATCH) {
        tx.insert(transcriptSoFar)
          .values(rows.slice(i, i + INSERT_BATCH))
          .run();
      }
      return true;
    },
    { behavior: "immediate" },
  );
}

/** What a reader gets of a video's text so far (`TextSoFar` in the contract, less the duration). */
export type TextSoFarRead = {
  segments: Segment[];
  /** Where the reader now stands; handed back as `after` to get only what is new. */
  next: number;
  /** True when `segments` are the text from its beginning, not a continuation of `after`. */
  fromStart: boolean;
  /** Where the last sentence the reader now holds ends; 0 while there is none. */
  coveredMs: number;
};

const NOTHING: TextSoFarRead = { segments: [], next: 0, fromStart: true, coveredMs: 0 };

/**
 * The text so far of the person's video, after the position they hold (`after`: the `next` of an
 * earlier answer, 0 for none), at most `limit` sentences at a time. Only while a transcribe job
 * for the video is running for this person: for anyone else's video, a video that is not being
 * transcribed, or a missing one, there is nothing.
 *
 * A position names the attempt it was given for. One from an attempt that is gone (the recognizer
 * was changed, the job started over) cannot be continued: the answer is then the current text
 * from its beginning, marked `fromStart`, and the reader drops what they held.
 */
export function readTextSoFar(
  db: Db,
  userId: string,
  videoId: string,
  after: number,
  limit: number,
): TextSoFarRead {
  // One read transaction: the end of the text and its sentences are of the same moment.
  return db.transaction((tx) => {
    const job = tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.videoId, videoId),
          eq(jobs.userId, userId),
          eq(jobs.kind, "transcribe"),
          eq(jobs.state, "running"),
        ),
      )
      .orderBy(desc(jobs.createdAt), desc(jobs.id))
      .limit(1)
      .get();
    const last = job ? lastRow(tx, job.id) : undefined;
    if (!job || !last || last.idx === HEAD) return NOTHING;
    const held = after % ROOM;
    const continues = after > 0 && Math.floor(after / ROOM) === last.run && held <= last.idx + 1;
    const from = continues ? held : 0;
    const rows = tx
      .select()
      .from(transcriptSoFar)
      .where(and(eq(transcriptSoFar.jobId, job.id), gte(transcriptSoFar.idx, from)))
      .orderBy(asc(transcriptSoFar.idx))
      .limit(limit)
      .all();
    return {
      segments: rows.map((row) => ({
        index: row.idx,
        startMs: row.startMs,
        endMs: row.endMs,
        text: row.text,
      })),
      next: last.run * ROOM + from + rows.length,
      fromStart: !continues,
      // Nothing new means the reader is at the end already.
      coveredMs: rows.at(-1)?.endMs ?? last.endMs,
    };
  });
}
