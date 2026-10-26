import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SeriesOverviewInput } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import {
  type Db,
  dataPaths,
  enqueueJob,
  keyContext,
  OVERVIEW_QUIET_MS,
  openDatabase,
  providerSettings,
  SecretBox,
  saveTranscript,
  series,
  user,
  videos,
} from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import type { WorkerSettings } from "./config";
import { createWorker } from "./runner";

let dir: string;
let db: Db;
const box = new SecretBox(randomBytes(32));
const T0 = 1_800_000_000_000;

const settings: WorkerSettings = {
  workerId: "test-worker",
  concurrency: 1,
  notesConcurrency: 1,
  jobTimeoutMs: 5_000,
  maxDurationMs: 3 * 3_600_000,
  leaseMs: 60_000,
  renewEveryMs: 1_000,
  progressEveryMs: 1_000,
  soFarEveryMs: 20,
  pollEveryMs: 1_000,
  sweepEveryMs: 1_000,
  heartbeatEveryMs: 1_000,
  cleanupEveryMs: 3_600_000,
  coverEveryMs: 60_000,
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "verbatim-overviews-"));
  db = openDatabase(":memory:");
  db.insert(user).values({ id: "u", name: "u", email: "u@example.test" }).run();
  const at = new Date(T0);
  db.insert(series)
    .values({
      id: "s",
      userId: "u",
      platform: "xiaoe",
      sourceKey: "xiaoe:a:c",
      title: "课",
      createdAt: at,
      updatedAt: at,
    })
    .run();
  for (const index of [2, 1]) {
    const id = `v${index}`;
    db.insert(videos)
      .values({
        id,
        userId: "u",
        platform: "xiaoe",
        title: `第${index}节`,
        seriesId: "s",
        seriesIndex: index,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    saveTranscript(
      db,
      id,
      {
        origin: "asr",
        engine: null,
        language: null,
        segments: [{ startMs: 0, endMs: 1_000, text: "秘密原文" }],
      },
      T0,
    );
  }
});
afterEach(() => {
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

function configureLlm() {
  db.insert(providerSettings)
    .values({
      userId: "u",
      slot: "llm",
      provider: "siliconflow",
      baseUrl: null,
      model: "llm-model",
      apiKeyCipher: box.seal("good-key-llm", keyContext("u", "llm")),
      keyHint: "",
      updatedAt: new Date(T0),
    })
    .run();
}

/** A worker on a clock the test moves, whose overviews go to `write`. */
function worker(clock: { now: number }, write: (input: SeriesOverviewInput) => Promise<string>) {
  const lines: string[] = [];
  const calls: SeriesOverviewInput[] = [];
  const platforms = fakePlatforms({
    writeSeriesOverview: async (input, credentials) => {
      calls.push(input);
      return { markdown: await write(input), model: credentials.model };
    },
  });
  const w = createWorker({
    db,
    platforms,
    paths: dataPaths(dir),
    box,
    settings,
    now: () => clock.now,
    log: (line) => lines.push(line),
  });
  return { w, lines, calls };
}

const stored = () => db.select().from(series).get();
/** Sets one overview column of the only series. */
const setSeries = (column: string, value: string | number) =>
  db.$client.run(`UPDATE series SET ${column} = ?`, [value]);

test("notes written for a series' parts get its overview written once it is quiet, from the notes in order", async () => {
  configureLlm();
  const clock = { now: T0 };
  const { w, lines, calls } = worker(clock, async () => "概述");
  enqueueJob(db, { videoId: "v2", userId: "u", kind: "notes" }, T0);
  enqueueJob(db, { videoId: "v1", userId: "u", kind: "notes" }, T0);
  while (w.tick() > 0) await w.idle();
  expect(stored()?.overviewWantedAt?.getTime()).toBe(T0);

  await w.writeOverviews();
  expect(calls).toHaveLength(0);
  clock.now = T0 + OVERVIEW_QUIET_MS;
  await w.writeOverviews();
  expect(calls.map((c) => c.parts.map((p) => [p.index, p.title]))).toEqual([
    [
      [1, "第1节"],
      [2, "第2节"],
    ],
  ]);
  expect(stored()).toMatchObject({
    overviewMarkdown: "概述",
    overviewModel: "llm-model",
    overviewState: "idle",
    overviewWantedAt: null,
    overviewSources: JSON.stringify({ v1: 1, v2: 1 }),
  });
  expect(lines.some((line) => line.startsWith("overview s written"))).toBe(true);
  expect(lines.join("\n")).not.toMatch(/概述|第1节|good-key/);
});

test("without a notes model the overview fails once and is not tried every round", async () => {
  setSeries("overview_wanted_at", 0);
  const clock = { now: T0 };
  const { w, lines, calls } = worker(clock, async () => "x");
  // Notes are needed to write from; the fake writes them without a model check here.
  configureLlm();
  enqueueJob(db, { videoId: "v1", userId: "u", kind: "notes" }, T0);
  while (w.tick() > 0) await w.idle();
  db.delete(providerSettings).run();
  setSeries("overview_wanted_at", 0);

  await w.writeOverviews();
  await w.writeOverviews();
  expect(calls).toHaveLength(0);
  expect(stored()).toMatchObject({
    overviewState: "failed",
    overviewErrorCode: "llm_not_configured",
  });
  expect(lines.filter((line) => line.startsWith("overview s"))).toHaveLength(1);
});

test("a model that fails leaves its code, without the key, and the overview it had", async () => {
  configureLlm();
  const clock = { now: T0 };
  const { w } = worker(clock, async () => {
    throw new JobFailure("llm_quota_exceeded", "余额不足 good-key-llm");
  });
  enqueueJob(db, { videoId: "v1", userId: "u", kind: "notes" }, T0);
  while (w.tick() > 0) await w.idle();
  setSeries("overview_markdown", "旧的");
  clock.now = T0 + OVERVIEW_QUIET_MS;
  await w.writeOverviews();
  expect(stored()).toMatchObject({
    overviewState: "failed",
    overviewErrorCode: "llm_quota_exceeded",
    overviewErrorDetail: "余额不足 ***",
    overviewMarkdown: "旧的",
    overviewWantedAt: null,
  });
});
