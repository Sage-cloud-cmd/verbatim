import { afterEach, expect, test } from "bun:test";
import { mcpTools } from "@verbatim/contract";
import { JobFailure, type Platforms } from "@verbatim/core";
import { user, videos } from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { testServer } from "../testing";
import { fakePipeline, noUploadLinks } from "./fake-library";
import { type ToolContext, toolHandlers } from "./tools";

let server: ReturnType<typeof testServer> | undefined;
afterEach(() => server?.cleanup());

const BV = "https://www.bilibili.com/video/BV1ab411c7de";
const THREE: Platforms["bilibiliParts"] = async () => ({
  title: "Codex课",
  parts: [1, 2, 3].map((p) => ({ p, name: `第${p}节`, durationMs: 60_000 })),
});

/** `transcribe_video` for Alice against the real library, Bilibili listing parts with `parts`. */
function setUp(parts: Platforms["bilibiliParts"] = THREE, limit = 10) {
  server = testServer({
    platforms: fakePlatforms({ bilibiliParts: parts }),
    limits: { maxActiveJobsPerUser: limit },
  });
  server.db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.test" }).run();
  const ctx: ToolContext = {
    library: server.library,
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline(),
    userId: "alice",
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: 0,
  };
  const db = server.db;
  return {
    call: (url: string, all_parts?: boolean) =>
      toolHandlers.transcribe_video(ctx, { url, ...(all_parts ? { all_parts } : {}) }),
    count: () => db.select().from(videos).all().length,
  };
}

test("all_parts hands every part over and says so in one sentence, the answer's fields as before", async () => {
  const { call, count } = setUp();
  const answer = await call(`${BV}?p=2`, true);
  expect(answer.text).toContain("整套共 3 节（分 P）：这次排队 3 节，0 节原来就在库里。");
  expect(count()).toBe(3);
  // DeepTutor checks answers against the fields it saw when it connected: no new ones.
  const shape = mcpTools.transcribe_video.output.shape;
  expect(Object.keys(answer.structured).filter((key) => !(key in shape))).toEqual([]);

  const again = await call(`${BV}?p=2`, true);
  expect(again.text).toContain("这次排队 0 节，3 节原来就在库里。");
  expect(count()).toBe(3);
});

test("the part this call added counts as queued, one there before as there before", async () => {
  const { call } = setUp();
  await call(BV);
  const answer = await call(`${BV}?p=2`, true);
  expect(answer.text).toContain("整套共 3 节（分 P）：这次排队 2 节，1 节原来就在库里。");
});

test("a full queue is said, with how many parts are left and how to go on", async () => {
  const { call, count } = setUp(THREE, 2);
  const answer = await call(`${BV}?p=3`, true);
  expect(answer.text).toContain(
    "这次排队 2 节，0 节原来就在库里；排队已满，其余 1 节没有提交，等前面的转完再用 all_parts=true 调用一次就会接着提交。",
  );
  expect(count()).toBe(2);
});

test("without all_parts the answer says which part of how many it is, and queues that one only", async () => {
  const { call, count } = setUp();
  const answer = await call(`${BV}?p=2`);
  expect(answer.text).toContain(
    "这是 3 节（分 P）里的第 2 节；用户要整套时，用同一链接加 all_parts=true 再调用。",
  );
  expect(count()).toBe(1);
});

test("one part, or Bilibili not listing them, adds nothing; a slow listing does not hold the answer", async () => {
  const one = setUp(async () => ({ title: "单集", parts: [{ p: 1, name: "", durationMs: 1 }] }));
  expect((await one.call(BV)).text).not.toContain("分 P");
  server?.cleanup();

  const refused = setUp(async () => {
    throw new JobFailure("source_unavailable", "视频不可见");
  });
  const quiet = await refused.call(BV);
  expect(quiet.text).not.toContain("分 P");
  expect(quiet.text).not.toContain("视频不可见");
  server?.cleanup();

  const slow = setUp(() => new Promise(() => {}));
  const started = Date.now();
  const answer = await slow.call(BV);
  expect(Date.now() - started).toBeLessThan(3_000);
  expect(answer.structured.video.title).toBe(BV);
});
