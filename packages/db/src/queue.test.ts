import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { user } from "./auth-schema";
import { type Db, openDatabase } from "./open";
import {
  claimNextJob,
  countActiveTranscriptions,
  enqueueClaimedJob,
  enqueueJob,
  findJob,
  finishJob,
  latestJobs,
  MAX_ATTEMPTS,
  MAX_LIVE_CHARS,
  queuePositions,
  releaseJob,
  renewLease,
  reportLive,
  requeueExpiredLeases,
  runningNotesLive,
} from "./queue";
import { jobs, videos } from "./schema";

let db: Db;
const LEASE = 60_000;

function addUser(id: string, banned = false) {
  db.insert(user)
    .values({ id, name: id, email: `${id}@x.test`, banned })
    .run();
}

function addJob(
  userId: string,
  at: number,
  kind: "transcribe" | "notes" = "transcribe",
  priority: 0 | 1 = 0,
) {
  const videoId = `v-${userId}-${at}`;
  const now = new Date(at);
  db.insert(videos)
    .values({ id: videoId, userId, platform: "web", title: "t", createdAt: now, updatedAt: now })
    .run();
  return enqueueJob(db, { videoId, userId, kind, priority }, at);
}

beforeEach(() => {
  db = openDatabase(":memory:");
  addUser("u1");
  addUser("u2");
});

test("workers take jobs oldest first, each job exactly once, and positions match that order", () => {
  const late = addJob("u1", 2_000);
  const early = addJob("u2", 1_000);
  expect([...queuePositions(db)]).toEqual([
    [early, 1],
    [late, 2],
  ]);
  expect(claimNextJob(db, "w1", LEASE, 5_000)?.id).toBe(early);
  expect(claimNextJob(db, "w2", LEASE, 5_000)?.id).toBe(late);
  expect(claimNextJob(db, "w3", LEASE, 5_000)).toBeNull();
  expect(findJob(db, early)?.leaseOwner).toBe("w1");
});

test("a worker asks for the kinds it has room for; a transcription's place counts transcriptions only", () => {
  const notes = addJob("u1", 1_000, "notes");
  const first = addJob("u2", 2_000);
  const second = addJob("u1", 3_000);
  // The notes job ahead of them takes no transcription slot, so it holds no place in their line.
  expect([...queuePositions(db)]).toEqual([
    [first, 1],
    [second, 2],
  ]);
  expect(claimNextJob(db, "w", LEASE, 5_000, [])).toBeNull();
  expect(claimNextJob(db, "w", LEASE, 5_000, ["transcribe"])?.id).toBe(first);
  expect(claimNextJob(db, "w", LEASE, 5_000, ["notes"])?.id).toBe(notes);
  expect(claimNextJob(db, "w", LEASE, 5_000, ["notes"])).toBeNull();
  expect(claimNextJob(db, "w", LEASE, 5_000, ["notes", "transcribe"])?.id).toBe(second);
});

/** Claims everything that is queued, one job at a time, and says in what order it went. */
function claimAll(): string[] {
  const order: string[] = [];
  for (
    let job = claimNextJob(db, "w", LEASE, 9_000);
    job;
    job = claimNextJob(db, "w", LEASE, 9_000)
  ) {
    order.push(job.id);
  }
  return order;
}

test("people take turns: a friend's one video goes after the first lesson of a long list, not after all of them", () => {
  const many = Array.from({ length: 10 }, (_, i) => addJob("u1", 1_000 + i));
  const one = addJob("u2", 2_000);
  const shown = [...queuePositions(db)].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  const claimed = claimAll();
  // B's video is claimed no later than A's second.
  expect(claimed.indexOf(one)).toBeLessThanOrEqual(claimed.indexOf(many[1] ?? ""));
  expect(claimed).toEqual([...many.slice(0, 1), one, ...many.slice(1)]);
  // The place people are shown is the place workers go by.
  expect(shown).toEqual(claimed);
});

test("a person's single video goes before their own course lessons, and nobody else's turn moves", () => {
  const lesson1 = addJob("u1", 1_000, "transcribe", 1);
  const lesson2 = addJob("u1", 1_001, "transcribe", 1);
  const lesson3 = addJob("u1", 1_002, "transcribe", 1);
  const first = addJob("u2", 2_000);
  const second = addJob("u2", 2_500);
  const single = addJob("u1", 3_000);
  const shown = [...queuePositions(db)].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  const claimed = claimAll();
  // u1's turns are where they were (1st, 3rd, 5th, 6th); the single video takes the first of
  // them, the lessons follow in their own order. u2 keeps exactly the places it had.
  expect(claimed).toEqual([single, first, lesson1, second, lesson2, lesson3]);
  expect(shown).toEqual(claimed);
});

test("someone with a job already running yields to someone with none, and only their own kind counts", () => {
  const running = addJob("u1", 500);
  expect(claimNextJob(db, "w0", LEASE, 600)?.id).toBe(running);
  const mine = addJob("u1", 1_000);
  const theirs = addJob("u2", 2_000);
  const shown = [...queuePositions(db)].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  expect(shown).toEqual([theirs, mine]);
  expect(claimAll()).toEqual([theirs, mine]);
});

test("a notes job being written does not take its owner's turn at transcription", () => {
  const notes = addJob("u1", 500, "notes");
  expect(claimNextJob(db, "w0", LEASE, 600, ["notes"])?.id).toBe(notes);
  const early = addJob("u1", 1_000);
  const late = addJob("u2", 2_000);
  expect(claimAll()).toEqual([early, late]);
});

test("jobs of disabled accounts wait without holding a queue position", () => {
  addUser("off", true);
  addJob("off", 1_000);
  const mine = addJob("u1", 2_000);
  expect([...queuePositions(db)]).toEqual([[mine, 1]]);
  expect(claimNextJob(db, "w1", LEASE, 5_000)?.id).toBe(mine);
  expect(claimNextJob(db, "w1", LEASE, 5_000)).toBeNull();
});

test("an expired lease goes back to the queue; the third expiry fails the job", () => {
  const id = addJob("u1", 1_000);
  let now = 10_000;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    expect(claimNextJob(db, `w${attempt}`, LEASE, now)?.attempt).toBe(attempt);
    expect(requeueExpiredLeases(db, now + LEASE - 1)).toEqual({ requeued: 0, failed: 0 });
    now += LEASE + 1;
    const swept = requeueExpiredLeases(db, now);
    expect(swept).toEqual(
      attempt < MAX_ATTEMPTS ? { requeued: 1, failed: 0 } : { requeued: 0, failed: 1 },
    );
  }
  const job = findJob(db, id);
  expect(job?.state).toBe("failed");
  expect(job?.errorCode).toBe("internal");
  expect(claimNextJob(db, "w9", LEASE, now)).toBeNull();
});

test("a worker that lost its lease can neither renew nor finish the job", () => {
  const id = addJob("u1", 1_000);
  claimNextJob(db, "old", LEASE, 10_000);
  requeueExpiredLeases(db, 10_000 + LEASE + 1);
  claimNextJob(db, "new", LEASE, 10_000 + LEASE + 2);
  expect(renewLease(db, id, "old", LEASE)).toBe(false);
  expect(finishJob(db, id, "old", { state: "succeeded" })).toBe(false);
  expect(finishJob(db, id, "new", { state: "succeeded" })).toBe(true);
  expect(findJob(db, id)?.state).toBe("succeeded");
});

test("a job queued in the same millisecond as the previous one is still the latest", () => {
  const first = addJob("u1", 1_000);
  const job = claimNextJob(db, "w", LEASE, 1_000);
  finishJob(db, job?.id ?? "", "w", { state: "failed", code: "asr_failed", detail: null }, 1_000);
  for (let i = 0; i < 20; i++) {
    const videoId = findJob(db, first)?.videoId ?? "";
    const next = enqueueJob(db, { videoId, userId: "u1", kind: "transcribe" }, 1_000);
    expect(latestJobs(db, [videoId], "transcribe").get(videoId)?.id).toBe(next);
  }
});

describe("a job added already claimed", () => {
  /** A transcribe job for a new video of u1's, held by "api" from 1 s on. */
  function held(videoId = "held") {
    const at = new Date(1_000);
    db.insert(videos)
      .values({
        id: videoId,
        userId: "u1",
        platform: "xiaoe",
        title: "t",
        createdAt: at,
        updatedAt: at,
      })
      .onConflictDoNothing()
      .run();
    return enqueueClaimedJob(
      db,
      { videoId, userId: "u1", kind: "transcribe" },
      "api",
      LEASE,
      1_000,
    );
  }

  test("is its owner's alone, in its first stage, and counts as the person's active transcription", () => {
    const id = held();
    expect(claimNextJob(db, "w1", LEASE, 2_000)).toBeNull();
    expect(findJob(db, id)?.stage).toBe("fetching");
    expect(countActiveTranscriptions(db, "u1")).toBe(1);
    expect(finishJob(db, id, "w1", { state: "succeeded" })).toBe(false);
    expect(
      finishJob(db, id, "api", { state: "failed", code: "download_failed", detail: null }),
    ).toBe(true);
  });

  test("handed back by its owner, a worker claims it with its attempt unused", () => {
    const id = held();
    expect(releaseJob(db, id, "api")).toBe(true);
    expect(claimNextJob(db, "w1", LEASE, 2_000)).toMatchObject({ id, attempt: 1 });
  });

  test("goes back to the queue when its lease runs out, unless its owner renews it", () => {
    const abandoned = held("abandoned");
    const renewed = held("renewed");
    expect(requeueExpiredLeases(db, 1_000 + LEASE - 1)).toEqual({ requeued: 0, failed: 0 });
    expect(renewLease(db, renewed, "api", LEASE, 1_000 + LEASE - 1)).toBe(true);
    expect(requeueExpiredLeases(db, 1_000 + LEASE + 1)).toEqual({ requeued: 1, failed: 0 });
    // Its second lease: the first was the owner that let it go.
    expect(claimNextJob(db, "w1", LEASE, 1_000 + LEASE + 2)).toMatchObject({
      id: abandoned,
      attempt: 2,
    });
  });

  test("in the same millisecond as the video's previous job, it is still the latest", () => {
    for (let i = 0; i < 20; i++) {
      const id = held();
      expect(latestJobs(db, ["held"], "transcribe").get("held")?.id).toBe(id);
      finishJob(db, id, "api", { state: "failed", code: "download_failed", detail: null }, 1_000);
    }
  });
});

describe("notes draft and thinking", () => {
  const LIVE = { draft: "## 一句话总结", thinking: "先通读转录" };

  /** A notes job claimed by w1 at 10 s, with a draft and thinking written. */
  function writing() {
    const id = addJob("u1", 1_000, "notes");
    const videoId = findJob(db, id)?.videoId ?? "";
    claimNextJob(db, "w1", LEASE, 10_000);
    expect(reportLive(db, id, "w1", LIVE)).toBe(true);
    return { id, videoId };
  }

  test("only the worker holding the lease writes them, and only their owner reads them", () => {
    const { id, videoId } = writing();
    expect(runningNotesLive(db, "u1", videoId)).toEqual(LIVE);
    expect(runningNotesLive(db, "u2", videoId)).toEqual({ draft: null, thinking: null });
    expect(reportLive(db, id, "w2", { draft: "别的 worker", thinking: "别的" })).toBe(false);
    expect(runningNotesLive(db, "u1", videoId)).toEqual(LIVE);
    // Empty text is nothing: a rewrite that has not written yet shows only its thinking.
    reportLive(db, id, "w1", { draft: "", thinking: "重新想" });
    expect(runningNotesLive(db, "u1", videoId)).toEqual({ draft: null, thinking: "重新想" });
  });

  test("past the contract's limit a draft keeps its start and thinking its latest part", () => {
    const { id, videoId } = writing();
    const long = "字".repeat(MAX_LIVE_CHARS - 1);
    reportLive(db, id, "w1", { draft: `${long}😀`, thinking: `😀${long}` });
    expect(runningNotesLive(db, "u1", videoId)).toEqual({ draft: long, thinking: long });
    reportLive(db, id, "w1", { draft: "", thinking: `旧的${"新".repeat(MAX_LIVE_CHARS)}` });
    expect(runningNotesLive(db, "u1", videoId).thinking).toBe("新".repeat(MAX_LIVE_CHARS));
  });

  const endings: [string, (id: string) => unknown][] = [
    ["succeeded", (id) => finishJob(db, id, "w1", { state: "succeeded" })],
    [
      "failed",
      (id) => finishJob(db, id, "w1", { state: "failed", code: "canceled", detail: null }),
    ],
    ["handed back", (id) => releaseJob(db, id, "w1")],
    ["taken back", () => requeueExpiredLeases(db, 10_000 + LEASE + 1)],
  ];
  for (const [how, end] of endings) {
    test(`both are gone once the job is ${how}`, () => {
      const { id } = writing();
      end(id);
      expect(findJob(db, id)).toMatchObject({ draft: null, thinking: null });
      expect(reportLive(db, id, "w1", LIVE)).toBe(false);
      expect(findJob(db, id)).toMatchObject({ draft: null, thinking: null });
    });
  }

  test("both are gone once a third lost lease fails the job", () => {
    const { id } = writing();
    db.update(jobs).set({ attempt: MAX_ATTEMPTS }).where(eq(jobs.id, id)).run();
    expect(requeueExpiredLeases(db, 10_000 + LEASE + 1)).toEqual({ requeued: 0, failed: 1 });
    expect(findJob(db, id)).toMatchObject({ draft: null, thinking: null });
  });
});
