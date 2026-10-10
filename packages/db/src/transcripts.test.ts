import { afterEach, beforeEach, expect, test } from "bun:test";
import { user } from "./auth-schema";
import { type Db, openDatabase } from "./open";
import { videos } from "./schema";
import {
  findTranscript,
  SPEAKERS_PENDING_MS,
  saveTranscript,
  settleSpeakers,
  speakersPending,
} from "./transcripts";

let db: Db;
const at = Date.UTC(2026, 9, 10, 12);
const text = { origin: "asr" as const, engine: null, language: null };
const segments = [{ startMs: 0, endMs: 1_000, text: "一" }];

beforeEach(() => {
  db = openDatabase(":memory:");
  db.insert(user).values({ id: "u", name: "u", email: "u@example.test" }).run();
  db.insert(videos)
    .values({
      id: "v",
      userId: "u",
      platform: "upload",
      title: "v",
      createdAt: new Date(at),
      updatedAt: new Date(at),
    })
    .run();
});
afterEach(() => db.$client.close());

const pending = (now: number) => {
  const row = findTranscript(db, "v");
  return row !== undefined && speakersPending(row, now);
};

test("'speakers still to come' is believed for a while, then the worker is taken for dead", () => {
  saveTranscript(db, "v", { ...text, segments, speakersPending: true }, at);
  expect(pending(at)).toBe(true);
  expect(pending(at + SPEAKERS_PENDING_MS - 1)).toBe(true);
  expect(pending(at + SPEAKERS_PENDING_MS)).toBe(false);
});

test("any other save of the transcript takes the mark away", () => {
  saveTranscript(db, "v", { ...text, segments, speakersPending: true }, at);
  saveTranscript(db, "v", { ...text, segments }, at + 1);
  expect(pending(at + 1)).toBe(false);
  expect(findTranscript(db, "v")?.revision).toBe(2);
});

test("settling takes the mark away only from the revision it was owed for", () => {
  saveTranscript(db, "v", { ...text, segments, speakersPending: true }, at);
  saveTranscript(db, "v", { ...text, segments, speakersPending: true }, at + 1);
  expect(settleSpeakers(db, "v", 1)).toBe(false);
  expect(pending(at + 1)).toBe(true);
  expect(settleSpeakers(db, "v", 2)).toBe(true);
  expect(pending(at + 1)).toBe(false);
  // Settling changes nothing else: same text, same revision.
  expect(findTranscript(db, "v")).toMatchObject({ revision: 2, segmentCount: 1 });
});
