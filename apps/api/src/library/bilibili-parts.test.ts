import { afterEach, beforeEach, expect, test } from "bun:test";
import { DomainError, JobFailure, type Platforms } from "@verbatim/core";
import { claimNextJob, finishJob, user, videos } from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { testServer } from "../testing";
import { createLibrary } from "./library";

let server: ReturnType<typeof testServer>;

beforeEach(() => {
  server = testServer();
  for (const id of ["alice", "bob"]) {
    server.db
      .insert(user)
      .values({ id, name: id, email: `${id}@example.test` })
      .run();
  }
});
afterEach(() => server.cleanup());

const BV = "https://www.bilibili.com/video/BV1ab411c7de";
const SERIES = "【完整版】Codex课，从入门到精通 #AI";
const PARTS = [
  { p: 1, name: "第一节", durationMs: 60_000 },
  { p: 2, name: "第二节", durationMs: 120_000 },
  { p: 3, name: "第三节", durationMs: null },
];

/** A library whose Bilibili lists `parts` for every video, with room for `limit` in each queue. */
function partsLibrary(
  limit = 10,
  bilibiliParts: Platforms["bilibiliParts"] = async () => ({ title: SERIES, parts: PARTS }),
) {
  let now = 1_000;
  return createLibrary({
    db: server.db,
    platforms: fakePlatforms({ bilibiliParts }),
    paths: server.paths,
    limits: { ...server.config.limits, maxActiveJobsPerUser: limit },
    downloads: server.downloads,
    now: () => (now += 1_000),
  });
}

function owned(userId: string) {
  return server.db
    .select()
    .from(videos)
    .all()
    .filter((row) => row.userId === userId);
}

/** Every queued job's video, in the order workers take them. */
function claimEverything(): (string | undefined)[] {
  const order: (string | undefined)[] = [];
  for (
    let job = claimNextJob(server.db, "w", 60_000);
    job;
    job = claimNextJob(server.db, "w", 60_000)
  )
    order.push(job.videoId);
  return order;
}

function failRunning(videoId: string) {
  const job = claimNextJob(server.db, "w", 60_000);
  expect(job?.videoId).toBe(videoId);
  finishJob(server.db, job?.id ?? "", "w", {
    state: "failed",
    code: "download_failed",
    detail: null,
  });
}

test("a video's parts are listed by their own names and addresses, each with the person's own video", async () => {
  const library = partsLibrary();
  const mine = await library.submit("alice", { kind: "url", url: `${BV}?p=2` });
  await library.submit("bob", { kind: "url", url: BV });

  const listed = await library.bilibiliParts("alice", `看这个 ${BV}?p=3&t=12 很好`);
  expect(listed.title).toBe(SERIES);
  expect(listed.tag).toBe("Codex课");
  expect(listed.parts.map(({ video, ...part }) => ({ ...part, video: video?.id ?? null }))).toEqual(
    [
      { p: 1, title: "第一节 #Codex课", durationMs: 60_000, pageUrl: BV, video: null },
      {
        p: 2,
        title: "第二节 #Codex课",
        durationMs: 120_000,
        pageUrl: `${BV}?p=2`,
        video: mine.video.id,
      },
      { p: 3, title: "第三节 #Codex课", durationMs: null, pageUrl: `${BV}?p=3`, video: null },
    ],
  );

  // A video of one part is called by its own title, and makes no category.
  const single = partsLibrary(10, async () => ({
    title: SERIES,
    parts: [{ p: 1, name: "录屏 1", durationMs: 5_000 }],
  }));
  const one = await single.bilibiliParts("alice", BV);
  expect(one).toMatchObject({ tag: null, parts: [{ p: 1, title: SERIES, pageUrl: BV }] });
});

test("Bilibili refusing, and a link that is not to a Bilibili video, are unsupported with the reason", async () => {
  const refused = partsLibrary(10, async () => {
    throw new JobFailure("source_unavailable", "视频仅 UP 主自己可见");
  });
  for (const call of [
    () => refused.bilibiliParts("alice", BV),
    () => refused.importBilibiliParts("alice", BV),
  ]) {
    const error = await call().catch((e) => e);
    expect(error).toBeInstanceOf(DomainError);
    expect({ code: error.code, message: error.message }).toEqual({
      code: "unsupported_source",
      message: "视频仅 UP 主自己可见",
    });
  }
  const other = await partsLibrary()
    .bilibiliParts("alice", "https://cdn.example.test/a.mp3")
    .catch((e) => e);
  expect(other).toMatchObject({ code: "unsupported_source" });
  expect(owned("alice")).toEqual([]);
});

test("handing every part over queues the missing and the failed, leaves the rest, and adds nothing twice", async () => {
  const library = partsLibrary();
  const failing = await library.submit("alice", { kind: "url", url: `${BV}?p=2` });
  failRunning(failing.video.id);
  const waiting = await library.submit("alice", { kind: "url", url: BV });

  const handed = await library.importBilibiliParts("alice", BV);
  expect({ queued: handed.queued, existing: handed.existing, limit: handed.limitReached }).toEqual({
    queued: 2,
    existing: 1,
    limit: false,
  });
  expect(handed.parts.map((part) => part.video?.transcript.state)).toEqual([
    "queued",
    "queued",
    "queued",
  ]);
  expect(handed.parts[0]?.video?.id).toBe(waiting.video.id);
  expect(handed.parts[1]?.video?.id).toBe(failing.video.id);
  // The new part is called what the list calls it until the worker knows better.
  expect(handed.parts[2]?.video).toMatchObject({ title: "第三节 #Codex课", durationMs: null });

  const again = await library.importBilibiliParts("alice", `${BV}?p=3`);
  expect({ queued: again.queued, existing: again.existing }).toEqual({ queued: 0, existing: 3 });
  expect(owned("alice")).toHaveLength(3);

  // Asked twice at once (a double click), the parts are still one video each.
  const [a, b] = await Promise.all([
    library.importBilibiliParts("bob", BV),
    library.importBilibiliParts("bob", BV),
  ]);
  expect(owned("bob")).toHaveLength(3);
  expect((a?.queued ?? 0) + (b?.queued ?? 0)).toBe(3);
});

test("a full queue stops the handing over where it is; the part the link names goes first", async () => {
  const library = partsLibrary(2);
  const handed = await library.importBilibiliParts("alice", `${BV}?p=3`);
  expect({ queued: handed.queued, existing: handed.existing, limit: handed.limitReached }).toEqual({
    queued: 2,
    existing: 0,
    limit: true,
  });
  expect(handed.parts.map((part) => part.video !== null)).toEqual([true, false, true]);

  expect(claimEverything()).toEqual([handed.parts[2]?.video?.id, handed.parts[0]?.video?.id]);
});

test("the parts other than the one the link names wait behind what the person asks for later", async () => {
  const library = partsLibrary();
  const handed = await library.importBilibiliParts("alice", `${BV}?p=2`);
  const later = await library.submit("alice", {
    kind: "url",
    url: "https://cdn.example.test/a.mp3",
  });
  const [p1, p2, p3] = handed.parts.map((part) => part.video?.id);
  expect(claimEverything()).toEqual([p2, later.video.id, p1, p3]);
});

test("parts added together are listed in their order by when they were added", async () => {
  // Nine, so that ties broken by the (random) ids could not pass for the order by chance.
  const nine = Array.from({ length: 9 }, (_, i) => ({
    p: i + 1,
    name: `第${i + 1}节`,
    durationMs: 1,
  }));
  const library = partsLibrary(10, async () => ({ title: SERIES, parts: nine }));
  const handed = await library.importBilibiliParts("alice", `${BV}?p=6`);
  const ids = handed.parts.map((part) => part.video?.id ?? "missing");
  const listed = async (sort: "oldest" | "newest") =>
    (await library.listVideos("alice", { limit: 10, sort })).items.map((video) => video.id);
  expect(await listed("oldest")).toEqual(ids);
  expect(await listed("newest")).toEqual([...ids].reverse());
});
