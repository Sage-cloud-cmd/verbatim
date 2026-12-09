import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { user } from "./auth-schema";
import { type Db, openDatabase } from "./open";
import { latestJobs } from "./queue";
import { notes, providerSettings, transcripts, videos } from "./schema";
import { findSharedTranscript, recordSharedTranscript } from "./shared";
import { saveTranscript } from "./transcripts";

let db: Db;
const at = Date.UTC(2026, 11, 9, 12);
const KEY = "bilibili:bv1xx:p1";
const said = [
  { startMs: 0, endMs: 1_000, text: "大家好。", speaker: 1 },
  { startMs: 1_000, endMs: 2_000, text: "今天讲数据库。", speaker: 2 },
];

type Platform = (typeof videos.$inferSelect)["platform"];

function addVideo(
  id: string,
  userId: string,
  extra: {
    platform?: Platform;
    sourceKey?: string | null;
    title?: string;
    titleEdited?: boolean;
  } = {},
) {
  db.insert(videos)
    .values({
      id,
      userId,
      platform: extra.platform ?? "bilibili",
      sourceKey: extra.sourceKey === undefined ? KEY : extra.sourceKey,
      title: extra.title ?? "B 站的标题",
      titleEdited: extra.titleEdited ?? false,
      durationMs: 2_000,
      createdAt: new Date(at),
      updatedAt: new Date(at),
    })
    .run();
}

/** Alice's finished transcript of `id`, with notes written from it. */
function transcribed(id: string, extra: Partial<Parameters<typeof saveTranscript>[2]> = {}) {
  const revision = saveTranscript(
    db,
    id,
    {
      origin: "asr",
      engine: "dashscope/qwen-audio-3.1-asr-flash",
      language: "zh",
      backupBecause: "百炼欠费",
      speakersMissing: null,
      segments: said,
      ...extra,
    },
    at,
  );
  db.delete(notes).where(eq(notes.videoId, id)).run();
  db.insert(notes)
    .values({
      videoId: id,
      markdown: "# 数据库入门",
      revision: 1,
      model: "qwen3.8-max",
      transcriptRevision: revision,
      createdAt: new Date(at),
      updatedAt: new Date(at),
    })
    .run();
  return revision;
}

const bob = { userId: "bob", platform: "bilibili" as const, sourceKey: KEY };

beforeEach(() => {
  db = openDatabase(":memory:");
  for (const id of ["alice", "bob"]) {
    db.insert(user)
      .values({ id, name: id, email: `${id}@example.test` })
      .run();
  }
  addVideo("a", "alice");
  addVideo("b", "bob");
});
afterEach(() => db.$client.close());

test("another person's finished transcript of the same public video: its text, times and speakers, its notes", () => {
  transcribed("a");
  const shared = findSharedTranscript(db, bob);
  expect(shared).toMatchObject({
    from: "a",
    engine: "dashscope/qwen-audio-3.1-asr-flash",
    language: "zh",
    segments: said,
    title: "B 站的标题",
    notes: { markdown: "# 数据库入门", model: "qwen3.8-max" },
  });
});

test("never one's own, never another video, never an upload or a bought course, never without a key", () => {
  transcribed("a");
  expect(findSharedTranscript(db, { ...bob, userId: "alice" })).toBeNull();
  expect(findSharedTranscript(db, { ...bob, sourceKey: "bilibili:bv1yy:p1" })).toBeNull();
  expect(findSharedTranscript(db, { ...bob, sourceKey: null })).toBeNull();
  for (const platform of ["upload", "xiaoe", "xuecheng"] as const) {
    addVideo(`a-${platform}`, "alice", { platform, sourceKey: `${platform}:1` });
    transcribed(`a-${platform}`);
    expect(findSharedTranscript(db, { ...bob, platform, sourceKey: `${platform}:1` })).toBeNull();
  }
});

test("only a whole transcript whose speakers are settled is shared", () => {
  transcribed("a", { gaps: [{ startMs: 500, endMs: 900 }] });
  expect(findSharedTranscript(db, bob)).toBeNull();
  transcribed("a", { speakersPending: true });
  expect(findSharedTranscript(db, bob)).toBeNull();
  transcribed("a");
  expect(findSharedTranscript(db, bob)).not.toBeNull();
});

test("what is the other person's own stays theirs: a title they gave, notes they edited, stale notes", () => {
  db.update(videos)
    .set({ title: "我自己的叫法", titleEdited: true })
    .where(eq(videos.id, "a"))
    .run();
  transcribed("a");
  db.update(notes).set({ edited: true }).where(eq(notes.videoId, "a")).run();
  expect(findSharedTranscript(db, bob)).toMatchObject({ title: null, notes: null });
  db.update(notes)
    .set({ edited: false, transcriptRevision: 0 })
    .where(eq(notes.videoId, "a"))
    .run();
  expect(findSharedTranscript(db, bob)?.notes).toBeNull();
});

test("the copy is the person's own transcript: no backup reason of the other's, notes copied, none queued", () => {
  transcribed("a");
  const shared = findSharedTranscript(db, bob);
  if (!shared) throw new Error("expected a shared transcript");
  const recorded = recordSharedTranscript(db, { id: "b", userId: "bob" }, shared, at);
  expect(recorded).toEqual({ revision: 1, notes: "copied" });
  const row = db.select().from(transcripts).where(eq(transcripts.videoId, "b")).get();
  expect(row).toMatchObject({
    origin: "asr",
    backupBecause: null,
    speakersMissing: null,
    gaps: null,
  });
  expect(db.select().from(notes).where(eq(notes.videoId, "b")).get()).toMatchObject({
    markdown: "# 数据库入门",
    edited: false,
    transcriptRevision: 1,
  });
  expect(latestJobs(db, ["b"], "notes").get("b")).toBeUndefined();
});

test("without notes to copy, notes are queued when the person has an LLM", () => {
  transcribed("a");
  db.update(notes).set({ edited: true }).where(eq(notes.videoId, "a")).run();
  db.insert(providerSettings)
    .values({
      userId: "bob",
      slot: "llm",
      provider: "dashscope",
      model: "qwen3.8-max",
      apiKeyCipher: "x",
      keyHint: "x",
      createdAt: new Date(at),
      updatedAt: new Date(at),
    } as typeof providerSettings.$inferInsert)
    .run();
  const shared = findSharedTranscript(db, bob);
  if (!shared) throw new Error("expected a shared transcript");
  expect(recordSharedTranscript(db, { id: "b", userId: "bob" }, shared, at).notes).toBe("queued");
  expect(latestJobs(db, ["b"], "notes").get("b")?.kind).toBe("notes");
});
