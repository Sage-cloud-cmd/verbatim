import { afterEach, beforeEach, expect, test } from "bun:test";
import { user } from "./auth-schema";
import { type Db, openDatabase } from "./open";
import { videos } from "./schema";
import { searchPage } from "./search";
import { saveTranscript } from "./transcripts";

let db: Db;
const day = 24 * 3_600_000;
const t0 = Date.UTC(2026, 9, 1);

beforeEach(() => {
  db = openDatabase(":memory:");
  for (const id of ["alice", "bob"])
    db.insert(user)
      .values({ id, name: id, email: `${id}@example.test` })
      .run();
});
afterEach(() => db.$client.close());

function video(userId: string, id: string, title: string, age: number, lines: string[] = []) {
  const at = new Date(t0 + age * day);
  db.insert(videos)
    .values({ id, userId, platform: "upload", title, createdAt: at, updatedAt: at })
    .run();
  if (lines.length > 0)
    saveTranscript(db, id, {
      origin: "asr",
      engine: null,
      language: null,
      segments: lines.map((text, i) => ({ startMs: i * 1_000, endMs: i * 1_000 + 900, text })),
    });
}

const shape = (page: ReturnType<typeof searchPage>) =>
  page.hits.map((h) => `${h.videoId}:${h.match}`);

test("across the library the videos named after the term come before the lines that say it", () => {
  // The newest video says the term three times; an older one is named after it.
  video("alice", "course", "梯度下降入门", 1);
  video("alice", "lecture", "第三讲", 5, ["梯度下降一", "梯度下降二", "梯度下降三"]);
  // Somebody else's video never shows up, whatever it says.
  video("bob", "other", "梯度下降", 9, ["梯度下降"]);

  const first = searchPage(db, "alice", "梯度下降", undefined, 0, 2, "titles_first");
  expect(first.total).toBe(4);
  expect(shape(first)).toEqual(["course:title", "lecture:transcript"]);

  // Paging by offset walks the same order: nothing twice, nothing missed.
  const second = searchPage(db, "alice", "梯度下降", undefined, 2, 2, "titles_first");
  expect([...shape(first), ...shape(second)]).toEqual([
    "course:title",
    "lecture:transcript",
    "lecture:transcript",
    "lecture:transcript",
  ]);
  expect(second.hits.map((h) => h.startMs)).toEqual([1_000, 2_000]);
});

test("unless asked for names first, evidence comes before the videos named after the term", () => {
  video("alice", "course", "梯度下降入门", 1);
  video("alice", "lecture", "第三讲", 5, ["梯度下降一", "梯度下降二"]);
  expect(shape(searchPage(db, "alice", "梯度下降", undefined, 0, 3))).toEqual([
    "lecture:transcript",
    "lecture:transcript",
    "course:title",
  ]);
});

test("inside one video its lines come first and its own title after them", () => {
  video("alice", "lecture", "梯度下降入门", 5, ["梯度下降一", "梯度下降二"]);
  video("alice", "course", "梯度下降总复习", 1);

  expect(shape(searchPage(db, "alice", "梯度下降", "lecture", 0, 10))).toEqual([
    "lecture:transcript",
    "lecture:transcript",
    "lecture:title",
  ]);
});
