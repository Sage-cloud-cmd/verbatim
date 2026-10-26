import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { user } from "./auth-schema";
import { type Db, openDatabase } from "./open";
import { enqueueJob } from "./queue";
import { jobs, notes, series, videos } from "./schema";
import { markSeriesOverviewWanted } from "./series";
import {
  claimSeriesOverview,
  failSeriesOverview,
  OVERVIEW_QUIET_MS,
  releaseSeriesOverview,
  renewSeriesOverviewLease,
  requeueExpiredSeriesOverviews,
  saveSeriesOverview,
  seriesOverviewParts,
} from "./series-overview";

let db: Db;
const LEASE = 60_000;
const T0 = 1_800_000_000_000;

function addSeries(id: string, userId = "u1") {
  const at = new Date(T0);
  db.insert(series)
    .values({
      id,
      userId,
      platform: "xiaoe",
      sourceKey: id,
      title: id,
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

function addPart(seriesId: string, index: number, withNotes = true, userId = "u1") {
  const id = `${seriesId}-p${index}`;
  const at = new Date(T0);
  db.insert(videos)
    .values({
      id,
      userId,
      platform: "xiaoe",
      title: `第${index}节`,
      seriesId,
      seriesIndex: index,
      createdAt: at,
      updatedAt: at,
    })
    .run();
  if (withNotes) {
    db.insert(notes)
      .values({
        videoId: id,
        markdown: `# 笔记${index}`,
        revision: index + 10,
        transcriptRevision: 1,
        createdAt: at,
        updatedAt: at,
      })
      .run();
  }
  return id;
}

const stored = (id: string) => db.select().from(series).where(eq(series.id, id)).get();

beforeEach(() => {
  db = openDatabase(":memory:");
  db.insert(user).values({ id: "u1", name: "u1", email: "u1@x.test" }).run();
  db.insert(user).values({ id: "u2", name: "u2", email: "u2@x.test" }).run();
  addSeries("s1");
});

test("an overview is due once the series has been quiet for a while, or at once when asked for", () => {
  const part = addPart("s1", 1);
  markSeriesOverviewWanted(db, [part], T0);
  expect(claimSeriesOverview(db, "w1", LEASE, T0 + OVERVIEW_QUIET_MS - 1)).toBeNull();
  // Quiet long enough, but a part is still being worked on.
  const job = enqueueJob(db, { videoId: part, userId: "u1", kind: "notes" }, T0);
  expect(claimSeriesOverview(db, "w1", LEASE, T0 + OVERVIEW_QUIET_MS)).toBeNull();
  db.update(jobs).set({ state: "succeeded" }).where(eq(jobs.id, job)).run();
  const claim = claimSeriesOverview(db, "w1", LEASE, T0 + OVERVIEW_QUIET_MS);
  expect(claim?.row.id).toBe("s1");
  // Being written: nobody else takes it.
  expect(claimSeriesOverview(db, "w2", LEASE, T0 + OVERVIEW_QUIET_MS)).toBeNull();

  addSeries("s2");
  const other = addPart("s2", 1);
  enqueueJob(db, { videoId: other, userId: "u1", kind: "transcribe" }, T0);
  db.update(series)
    .set({ overviewWantedAt: new Date(0) })
    .where(eq(series.id, "s2"))
    .run();
  expect(claimSeriesOverview(db, "w1", LEASE, T0)?.row.id).toBe("s2");
});

test("saving answers the wish only when no new one came while it was written", () => {
  const [a, b] = [addPart("s1", 1), addPart("s1", 2)];
  addPart("s1", 3, false);
  markSeriesOverviewWanted(db, [a], T0);
  const at = T0 + OVERVIEW_QUIET_MS;
  let claim = claimSeriesOverview(db, "w1", LEASE, at);
  if (!claim) throw new Error("not claimed");
  const sources = Object.fromEntries(
    seriesOverviewParts(db, claim.row).map((p) => [p.videoId, p.revision]),
  );
  expect(saveSeriesOverview(db, claim, "w1", { markdown: "概述", model: "m", sources }, at)).toBe(
    true,
  );
  expect(stored("s1")).toMatchObject({
    overviewMarkdown: "概述",
    overviewState: "idle",
    overviewWantedAt: null,
    overviewSources: JSON.stringify({ [a]: 11, [b]: 12 }),
  });

  markSeriesOverviewWanted(db, [b], at);
  claim = claimSeriesOverview(db, "w1", LEASE, at + OVERVIEW_QUIET_MS);
  if (!claim) throw new Error("not claimed");
  markSeriesOverviewWanted(db, [b], at + OVERVIEW_QUIET_MS + 5);
  expect(saveSeriesOverview(db, claim, "w1", { markdown: "新", model: "m", sources }, at)).toBe(
    true,
  );
  expect(stored("s1")?.overviewWantedAt?.getTime()).toBe(at + OVERVIEW_QUIET_MS + 5);
});

test("a failure is kept and not tried again until wanted again; a lost lease stores nothing", () => {
  const part = addPart("s1", 1);
  markSeriesOverviewWanted(db, [part], T0);
  const at = T0 + OVERVIEW_QUIET_MS;
  const claim = claimSeriesOverview(db, "w1", LEASE, at);
  if (!claim) throw new Error("not claimed");
  expect(saveSeriesOverview(db, claim, "w2", { markdown: "x", model: "m", sources: {} }, at)).toBe(
    false,
  );
  expect(failSeriesOverview(db, claim, "w1", { code: "llm_failed", detail: "坏了" })).toBe(true);
  expect(stored("s1")).toMatchObject({
    overviewState: "failed",
    overviewErrorCode: "llm_failed",
    overviewErrorDetail: "坏了",
    overviewWantedAt: null,
    overviewMarkdown: null,
  });
  expect(claimSeriesOverview(db, "w1", LEASE, at + 10 * OVERVIEW_QUIET_MS)).toBeNull();
  markSeriesOverviewWanted(db, [part], at);
  expect(claimSeriesOverview(db, "w1", LEASE, at + OVERVIEW_QUIET_MS)?.row.id).toBe("s1");
});

test("a lease nobody renews, or one handed back, goes back to waiting with its wish", () => {
  const part = addPart("s1", 1);
  markSeriesOverviewWanted(db, [part], T0);
  const at = T0 + OVERVIEW_QUIET_MS;
  const claim = claimSeriesOverview(db, "w1", LEASE, at);
  if (!claim) throw new Error("not claimed");
  expect(renewSeriesOverviewLease(db, "s1", "w1", LEASE, at + LEASE - 1)).toBe(true);
  expect(requeueExpiredSeriesOverviews(db, at + 2 * LEASE - 2)).toBe(0);
  expect(requeueExpiredSeriesOverviews(db, at + 2 * LEASE)).toBe(1);
  expect(renewSeriesOverviewLease(db, "s1", "w1", LEASE, at + 2 * LEASE)).toBe(false);
  const again = claimSeriesOverview(db, "w2", LEASE, at + 2 * LEASE);
  if (!again) throw new Error("not claimed again");
  expect(releaseSeriesOverview(db, again, "w2")).toBe(true);
  expect(stored("s1")).toMatchObject({ overviewState: "idle", overviewWantedAt: new Date(T0) });
});

test("the parts read are the owner's ones with notes, in series order", () => {
  addPart("s1", 3);
  addPart("s1", 1);
  addPart("s1", 2, false);
  addPart("s1", 4, true, "u2");
  expect(seriesOverviewParts(db, { id: "s1", userId: "u1" }).map((p) => p.index)).toEqual([1, 3]);
});
