import { beforeEach, expect, test } from "bun:test";
import { user } from "./auth-schema";
import { type Db, openDatabase } from "./open";
import {
  claimNextJob,
  enqueueJob,
  findJob,
  finishJob,
  latestJobs,
  MAX_ATTEMPTS,
  queuePositions,
  renewLease,
  requeueExpiredLeases,
} from "./queue";
import { videos } from "./schema";

let db: Db;
const LEASE = 60_000;

function addUser(id: string, banned = false) {
  db.insert(user)
    .values({ id, name: id, email: `${id}@x.test`, banned })
    .run();
}

function addJob(userId: string, at: number) {
  const videoId = `v-${userId}-${at}`;
  const now = new Date(at);
  db.insert(videos)
    .values({ id: videoId, userId, platform: "web", title: "t", createdAt: now, updatedAt: now })
    .run();
  return enqueueJob(db, { videoId, userId, kind: "transcribe" }, at);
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
