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

test("across the library videos take turns, a few lines each, the one with most matches first", () => {
  // The oldest lesson says the term thirty times; the newer two four times each.
  const says = (n: number) => Array.from({ length: n }, (_, i) => `梯度下降第${i}次`);
  video("alice", "l3", "第三讲", 1, says(30));
  video("alice", "l2", "第二讲", 2, says(4));
  video("alice", "l1", "第一讲", 3, says(4));
  const at = (page: ReturnType<typeof searchPage>) =>
    page.hits.map((h) => `${h.videoId}@${(h.startMs ?? 0) / 1_000}`);

  const first = searchPage(db, "alice", "梯度下降", undefined, 0, 10);
  expect(at(first)).toEqual([
    "l3@0",
    "l3@1",
    "l3@2",
    "l1@0",
    "l1@1",
    "l1@2",
    "l2@0",
    "l2@1",
    "l2@2",
    "l3@3",
  ]);
  expect(first.total).toBe(38);
  expect(first.videos).toEqual([
    { videoId: "l3", title: "第三讲", hits: 30 },
    { videoId: "l1", title: "第一讲", hits: 4 },
    { videoId: "l2", title: "第二讲", hits: 4 },
  ]);

  // Page after page by offset: every match exactly once, in one order.
  const seen: string[] = [];
  for (let offset = 0; offset < first.total; offset += 7) {
    seen.push(...at(searchPage(db, "alice", "梯度下降", undefined, offset, 7)));
  }
  expect(seen).toEqual(at(searchPage(db, "alice", "梯度下降", undefined, 0, 50)));
  expect(new Set(seen).size).toBe(38);
  expect(seen.slice(10, 15)).toEqual(["l3@4", "l3@5", "l1@3", "l2@3", "l3@6"]);
});

test("the per-video counts include videos only named after the term, and not other people's", () => {
  video("alice", "named", "梯度下降入门", 1);
  video("alice", "both", "梯度下降复习", 2, ["梯度下降一", "梯度下降二"]);
  video("bob", "other", "梯度下降", 3, ["梯度下降"]);
  const page = searchPage(db, "alice", "梯度下降", undefined, 0, 1, "titles_first");
  expect(page.videos).toEqual([
    { videoId: "both", title: "梯度下降复习", hits: 3 },
    { videoId: "named", title: "梯度下降入门", hits: 1 },
  ]);
  expect(page.total).toBe(4);
  // Within one video nothing is counted per video: the page is that video's.
  expect(searchPage(db, "alice", "梯度下降", "both", 0, 10).videos).toBeNull();
});

test("names first, a video's own title does not take the place of one of its lines in a turn", () => {
  video("alice", "named", "梯度下降入门", 1, [
    "梯度下降一",
    "梯度下降二",
    "梯度下降三",
    "梯度下降四",
  ]);
  video("alice", "plain", "第二讲", 2, ["梯度下降五", "梯度下降六", "梯度下降七", "梯度下降八"]);
  const page = searchPage(db, "alice", "梯度下降", undefined, 0, 9, "titles_first");
  expect(page.hits.map((h) => `${h.videoId}:${h.snippet}`)).toEqual([
    "named:梯度下降入门",
    "named:梯度下降一",
    "named:梯度下降二",
    "named:梯度下降三",
    "plain:梯度下降五",
    "plain:梯度下降六",
    "plain:梯度下降七",
    "named:梯度下降四",
    "plain:梯度下降八",
  ]);
});
