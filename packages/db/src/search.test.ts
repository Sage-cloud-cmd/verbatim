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

/** A small library made up at random from `seed`: who has which video, its title and lines. */
function randomLibrary(seed: number) {
  let state = seed;
  const rand = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const text = (length: number) =>
    Array.from({ length }, () => "的我们学习ab，"[Math.floor(rand() * 8)]).join("");
  const made: { userId: string; id: string; title: string; age: number; lines: string[] }[] = [];
  for (let i = 0; i < 16; i++) {
    const userId = i % 5 === 4 ? "bob" : "alice";
    // Several videos share a day: the id has to settle their order.
    const age = Math.floor(rand() * 4);
    const count = rand() < 0.2 ? 0 : Math.floor(rand() * 30);
    // Many lines say one phrase too, for searches through the index with many matches a video.
    const lines = Array.from(
      { length: count },
      () => text(2 + Math.floor(rand() * 6)) + (rand() < 0.4 ? "学习的方法" : ""),
    );
    const entry = { userId, id: `v${Math.floor(rand() * 1e6)}-${i}`, title: text(5), age, lines };
    made.push(entry);
    video(userId, entry.id, entry.title, age, lines);
  }
  return made;
}

/**
 * The order searches across the library promise, written out plainly: per video its lines with
 * the term in spoken order, three at a time, videos in turn by matches, then newest, then id;
 * titles as one kind before or after the lines.
 */
function promised(
  library: ReturnType<typeof randomLibrary>,
  q: string,
  order: "lines_first" | "titles_first",
) {
  const matched = library
    .filter((v) => v.userId === "alice")
    .map((v) => ({
      v,
      lines: v.lines.flatMap((line, i) => (line.includes(q) ? [i] : [])),
      titled: v.title.includes(q),
    }))
    .filter((m) => m.lines.length > 0 || m.titled)
    .map((m) => ({ ...m, hits: m.lines.length + (m.titled ? 1 : 0) }))
    .sort(
      (a, b) =>
        b.hits - a.hits || b.v.age - a.v.age || (a.v.id < b.v.id ? 1 : a.v.id > b.v.id ? -1 : 0),
    );
  const titles = matched.filter((m) => m.titled).map((m) => `${m.v.id}:title`);
  const lines: string[] = [];
  for (let first = 0; matched.some((m) => m.lines.length > first); first += 3) {
    for (const m of matched)
      for (const i of m.lines.slice(first, first + 3)) lines.push(`${m.v.id}@${i}`);
  }
  return {
    hits: order === "titles_first" ? [...titles, ...lines] : [...lines, ...titles],
    videos: matched.slice(0, 50).map((m) => ({ videoId: m.v.id, title: m.v.title, hits: m.hits })),
  };
}

test("whatever the library, page after page across it is exactly the promised order", () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    db.$client.exec("DELETE FROM videos");
    const library = randomLibrary(seed);
    // One and two characters are looked for line by line, three and more through the index.
    for (const q of ["的", "我们", "a", "方法", "学习的", "的方法", "我们的", "的的的的"]) {
      for (const order of ["lines_first", "titles_first"] as const) {
        const want = promised(library, q, order);
        for (const size of [1, 4, 50]) {
          const seen: string[] = [];
          for (let offset = 0; offset <= want.hits.length; offset += size) {
            const page = searchPage(db, "alice", q, undefined, offset, size, order);
            expect([seed, q, order, page.total]).toEqual([seed, q, order, want.hits.length]);
            expect(page.videos).toEqual(want.videos);
            for (const hit of page.hits) {
              seen.push(
                hit.match === "title"
                  ? `${hit.videoId}:title`
                  : `${hit.videoId}@${(hit.startMs ?? 0) / 1_000}`,
              );
              const line = library.find((v) => v.id === hit.videoId)?.lines[
                (hit.startMs ?? 0) / 1_000
              ];
              expect(hit.snippet).toBe(hit.match === "title" ? hit.title : (line ?? "?"));
            }
          }
          expect([seed, q, order, size, seen]).toEqual([seed, q, order, size, want.hits]);
        }
      }
    }
  }
});
