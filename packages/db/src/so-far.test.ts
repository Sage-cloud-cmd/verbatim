import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SegmentInput } from "@verbatim/contract";
import { eq } from "drizzle-orm";
import { user } from "./auth-schema";
import { type Db, openDatabase } from "./open";
import {
  claimNextJob,
  enqueueJob,
  finishJob,
  MAX_ATTEMPTS,
  releaseJob,
  renewLease,
  reportProgress,
  requeueExpiredLeases,
} from "./queue";
import { jobs, transcriptSoFar, videos } from "./schema";
import { appendTextSoFar, beginTextSoFar, readTextSoFar } from "./so-far";
import { deleteVideo } from "./videos";

let db: Db;
const LEASE = 60_000;
const AT = Date.UTC(2026, 9, 10, 12);
const PAGE = 10_000;

/** `count` sentences of four seconds each, the first at `fromSecond`. */
function sentences(count: number, fromSecond = 0): SegmentInput[] {
  return Array.from({ length: count }, (_, i) => ({
    startMs: (fromSecond + i * 4) * 1000,
    endMs: (fromSecond + i * 4 + 4) * 1000,
    text: `第 ${fromSecond + i * 4} 秒的话。`,
  }));
}

function addVideo(id: string, userId: string) {
  const now = new Date(AT);
  db.insert(videos)
    .values({ id, userId, platform: "web", title: id, createdAt: now, updatedAt: now })
    .run();
}

/** A video of `userId` whose transcribe job worker `w` has just taken. */
function running(videoId = "v", userId = "u") {
  addVideo(videoId, userId);
  const jobId = enqueueJob(db, { videoId, userId, kind: "transcribe" }, AT);
  expect(claimNextJob(db, "w", LEASE, AT)?.id).toBe(jobId);
  return jobId;
}

/** Starts an attempt and stores `count` sentences under it. */
function written(jobId: string, count: number) {
  const run = beginTextSoFar(db, jobId, "w") as number;
  expect(appendTextSoFar(db, { jobId, workerId: "w", run, from: 0 }, sentences(count))).toBe(true);
  return run;
}

/** Every row there is, and the sentences among them (an attempt's first row holds none). */
const rows = () => db.select().from(transcriptSoFar).all();
const stored = () => rows().filter((row) => row.idx >= 0);
const texts = (read: { segments: { text: string }[] }) => read.segments.map((s) => s.text);

beforeEach(() => {
  db = openDatabase(":memory:");
  for (const id of ["u", "other"]) {
    db.insert(user)
      .values({ id, name: id, email: `${id}@x.test` })
      .run();
  }
});
afterEach(() => db.$client.close());

describe("writing", () => {
  test("the text only grows at its end: an append anywhere else is refused and changes nothing", () => {
    const jobId = running();
    const run = written(jobId, 3);
    const at = { jobId, workerId: "w", run };
    // A hole, a repeat of what is there, and the start again.
    for (const from of [4, 2, 0]) {
      expect(appendTextSoFar(db, { ...at, from }, sentences(2, 100))).toBe(false);
    }
    expect(readTextSoFar(db, "u", "v", 0, PAGE)).toMatchObject({
      segments: sentences(3).map((s, index) => ({ ...s, index })),
      coveredMs: 12_000,
    });
    // Right behind the last one it goes in, and the order is the order it was written in.
    expect(appendTextSoFar(db, { ...at, from: 3 }, sentences(2, 12))).toBe(true);
    const all = readTextSoFar(db, "u", "v", 0, PAGE);
    expect(all.segments.map((s) => s.index)).toEqual([0, 1, 2, 3, 4]);
    expect(all.segments.map((s) => s.startMs)).toEqual([0, 4_000, 8_000, 12_000, 16_000]);
    expect(all.coveredMs).toBe(20_000);
  });

  test("an append leaves what is stored alone: it writes its own sentences and no more", () => {
    const jobId = running();
    const run = written(jobId, 200);
    const changes = () =>
      (db.$client.query("select total_changes() as n").get() as { n: number }).n;
    const before = changes();
    const at = { jobId, workerId: "w", run, from: 200 };
    expect(appendTextSoFar(db, at, sentences(3, 800))).toBe(true);
    expect(changes() - before).toBe(3);
    expect(stored()).toHaveLength(203);
  });

  test("only the worker that holds the job writes, and only while it holds it", () => {
    const jobId = running();
    // Someone else, before anything is there: nothing begins, nothing is stored.
    expect(beginTextSoFar(db, jobId, "someone-else")).toBeNull();
    // Nor is anything stored for an attempt that was never begun.
    expect(appendTextSoFar(db, { jobId, workerId: "w", run: 5, from: 0 }, sentences(1))).toBe(
      false,
    );
    expect(rows()).toEqual([]);
    const run = written(jobId, 2);
    const next = (workerId: string) =>
      appendTextSoFar(db, { jobId, workerId, run, from: stored().length }, sentences(1, 50));
    expect(next("someone-else")).toBe(false);
    // Nor does someone else's new attempt take away what the holder has written.
    expect(beginTextSoFar(db, jobId, "someone-else")).toBeNull();
    expect(stored()).toHaveLength(2);
    expect(next("w")).toBe(true);
    expect(stored()).toHaveLength(3);
    // The job is over: its own worker cannot write any more either.
    finishJob(db, jobId, "w", { state: "failed", code: "asr_failed", detail: null }, AT);
    expect(beginTextSoFar(db, jobId, "w")).toBeNull();
    expect(appendTextSoFar(db, { jobId, workerId: "w", run, from: 0 }, sentences(1))).toBe(false);
    expect(rows()).toEqual([]);
    // What counts is that the job is running, not only whose name is on it.
    db.update(jobs).set({ leaseOwner: "w" }).where(eq(jobs.id, jobId)).run();
    expect(beginTextSoFar(db, jobId, "w")).toBeNull();
    expect(rows()).toEqual([]);
  });

  test("a new attempt inside the same job starts from nothing, and the old one cannot add to it", () => {
    const jobId = running();
    const primary = written(jobId, 4);
    const backup = beginTextSoFar(db, jobId, "w") as number;
    expect(backup).not.toBe(primary);
    expect(stored()).toEqual([]);
    // To a reader that is nothing at all, as before recognition had got anywhere.
    expect(readTextSoFar(db, "u", "v", 0, PAGE)).toEqual({
      segments: [],
      next: 0,
      fromStart: true,
      coveredMs: 0,
    });
    // The attempt that was given up comes back late: with its next sentences, or as if it had
    // none yet. Neither gets in, before the new attempt has written anything or after.
    const late = { jobId, workerId: "w", run: primary };
    for (const from of [4, 0]) {
      expect(appendTextSoFar(db, { ...late, from }, sentences(1, 16))).toBe(false);
    }
    expect(appendTextSoFar(db, { jobId, workerId: "w", run: backup, from: 0 }, sentences(2))).toBe(
      true,
    );
    expect(appendTextSoFar(db, { ...late, from: 2 }, sentences(1, 99))).toBe(false);
    expect(texts(readTextSoFar(db, "u", "v", 0, PAGE))).toEqual(texts({ segments: sentences(2) }));
  });
});

describe("the text goes with its attempt", () => {
  test.each([
    ["the job succeeds", (id: string) => finishJob(db, id, "w", { state: "succeeded" }, AT)],
    [
      "the job fails",
      (id: string) =>
        finishJob(db, id, "w", { state: "failed", code: "asr_failed", detail: null }, AT),
    ],
    ["the job is handed back to the queue", (id: string) => releaseJob(db, id, "w")],
    ["the lease runs out", () => requeueExpiredLeases(db, AT + LEASE + 1)],
    ["the video is deleted", () => deleteVideo(db, "u", "v")],
  ] as [string, (jobId: string) => unknown][])("when %s", (_, end) => {
    const jobId = running();
    written(jobId, 5);
    // Another video's text is not touched by any of it (its lease has long to run).
    const bystander = running("v2");
    written(bystander, 2);
    renewLease(db, bystander, "w", 10 * LEASE, AT);
    end(jobId);
    expect(new Set(rows().map((row) => row.jobId))).toEqual(new Set([bystander]));
    expect(readTextSoFar(db, "u", "v", 0, PAGE).segments).toEqual([]);
    expect(readTextSoFar(db, "u", "v2", 0, PAGE).segments).toHaveLength(2);
  });

  test("when the lease runs out for the last time and the job fails for good", () => {
    const jobId = running();
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      requeueExpiredLeases(db, AT + attempt * (LEASE + 1));
      claimNextJob(db, "w", LEASE, AT + attempt * (LEASE + 1));
    }
    written(jobId, 5);
    expect(requeueExpiredLeases(db, AT + 10 * LEASE)).toEqual({ requeued: 0, failed: 1 });
    expect(rows()).toEqual([]);
  });

  test("a job taken again never starts with text in it, whoever left some behind", () => {
    const jobId = running();
    releaseJob(db, jobId, "w");
    // Put there behind the queue's back, as a writer with a bug might.
    db.insert(transcriptSoFar)
      .values({ jobId, idx: 0, run: 7, startMs: 0, endMs: 1_000, text: "上一次的。" })
      .run();
    // Not shown while nobody is working on the video...
    expect(readTextSoFar(db, "u", "v", 0, PAGE).segments).toEqual([]);
    // ...and gone the moment somebody is again.
    expect(claimNextJob(db, "w", LEASE, AT + 1)?.id).toBe(jobId);
    expect(rows()).toEqual([]);
  });

  test("renewing the lease and reporting progress leave it alone", () => {
    const jobId = running();
    written(jobId, 5);
    expect(renewLease(db, jobId, "w", LEASE, AT + 1_000)).toBe(true);
    expect(reportProgress(db, jobId, "w", "transcribing", 40)).toBe(true);
    expect(stored()).toHaveLength(5);
  });
});

describe("reading", () => {
  test("only the owner reads it, and only what comes after the position they hold", () => {
    const jobId = running();
    const run = written(jobId, 3);
    expect(readTextSoFar(db, "other", "v", 0, PAGE)).toEqual({
      segments: [],
      next: 0,
      fromStart: true,
      coveredMs: 0,
    });
    expect(readTextSoFar(db, "u", "missing", 0, PAGE).segments).toEqual([]);

    const first = readTextSoFar(db, "u", "v", 0, PAGE);
    expect(first).toMatchObject({ fromStart: true, coveredMs: 12_000 });
    expect(first.segments).toHaveLength(3);
    // Nothing new: nothing comes, and the reader stays where they are.
    expect(readTextSoFar(db, "u", "v", first.next, PAGE)).toEqual({
      segments: [],
      next: first.next,
      fromStart: false,
      coveredMs: 12_000,
    });
    appendTextSoFar(db, { jobId, workerId: "w", run, from: 3 }, sentences(2, 12));
    const more = readTextSoFar(db, "u", "v", first.next, PAGE);
    expect(more).toMatchObject({ fromStart: false, coveredMs: 20_000 });
    expect(more.segments.map((s) => s.index)).toEqual([3, 4]);
    expect(more.next).toBeGreaterThan(first.next);
  });

  test("an answer holds a limited number of sentences; the next request carries on from there", () => {
    const jobId = running();
    written(jobId, 5);
    const first = readTextSoFar(db, "u", "v", 0, 2);
    expect(first.segments.map((s) => s.index)).toEqual([0, 1]);
    // How far the reader has got, not how far the text goes.
    expect(first.coveredMs).toBe(8_000);
    const second = readTextSoFar(db, "u", "v", first.next, 2);
    expect(second.segments.map((s) => s.index)).toEqual([2, 3]);
    expect(second.fromStart).toBe(false);
    const third = readTextSoFar(db, "u", "v", second.next, 2);
    expect(third.segments.map((s) => s.index)).toEqual([4]);
    expect(third.coveredMs).toBe(20_000);
  });

  test("a position from an attempt that is gone is answered with the new text from its start", () => {
    const jobId = running();
    written(jobId, 3);
    const held = readTextSoFar(db, "u", "v", 0, PAGE).next;
    // The backup recognizer takes over and gets further than the reader had got.
    const backup = beginTextSoFar(db, jobId, "w") as number;
    appendTextSoFar(db, { jobId, workerId: "w", run: backup, from: 0 }, sentences(5, 1));
    const answer = readTextSoFar(db, "u", "v", held, PAGE);
    expect(answer.fromStart).toBe(true);
    expect(answer.segments.map((s) => s.index)).toEqual([0, 1, 2, 3, 4]);
    expect(answer.segments[0]?.startMs).toBe(1_000);
    // A position that was never handed out is treated the same.
    for (const after of [1, 3, answer.next + 1, 2 ** 40]) {
      const strange = readTextSoFar(db, "u", "v", after, PAGE);
      expect({ after, fromStart: strange.fromStart, count: strange.segments.length }).toEqual({
        after,
        fromStart: true,
        count: 5,
      });
    }
  });
});
