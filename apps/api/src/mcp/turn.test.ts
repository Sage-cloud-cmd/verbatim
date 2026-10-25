import { expect, test } from "bun:test";
import { mcpTools, type Segment, type VideoDetail } from "@verbatim/contract";
import {
  appendTextSoFar,
  beginTextSoFar,
  claimNextJob,
  enqueueJob,
  insertVideo,
  recordHeartbeat,
  user,
} from "@verbatim/db";
import { testServer } from "../testing";
import { fakeLibrary, fakePipeline, fakeVideo, noUploadLinks } from "./fake-library";
import { dbPipeline } from "./index";
import { type ToolContext, toolHandlers } from "./tools";
import { type Run, WAITS_AHEAD, type WaitClock } from "./wait";

// One DeepTutor turn: the model has 8 rounds for everything, each call that holds on takes one,
// and after the transcript is there it still has to read it and answer. What a long video gets
// within that, against a worker whose pace is the one measured on the server (43 minutes in 96
// seconds: some 27 seconds of audio a second).

const MINUTE = 60_000;
const SPEED = 27;

/** One sentence every 5 seconds of the video, saying where it is. */
function sentences(durationMs: number): Segment[] {
  return Array.from({ length: Math.floor(durationMs / 5_000) }, (_, index) => ({
    index,
    startMs: index * 5_000,
    endMs: index * 5_000 + 4_500,
    text: `第 ${index} 句，讲到第 ${Math.floor((index * 5) / 60)} 分钟的内容。`,
  }));
}

/**
 * A video `minutes` long whose transcription starts when the clock does and runs at `SPEED`,
 * recognising the video from its start as it goes, the way the worker hands its text over.
 */
function transcription(minutes: number, overrides: Partial<VideoDetail> = {}) {
  let now = 0;
  const sleeps: number[] = [];
  const clock: WaitClock = {
    now: () => now,
    async sleep(ms) {
      sleeps.push(ms);
      now += ms;
    },
  };
  const durationMs = minutes * MINUTE;
  const runMs = durationMs / SPEED;
  const all = sentences(durationMs);
  const video = fakeVideo(
    "alice",
    "v1",
    { durationMs, notes: { state: "waiting" }, ...overrides },
    all,
  );
  const library = fakeLibrary([video]);
  const read = library.getVideo.bind(library);
  library.getVideo = async (userId, id) => {
    const detail = await read(userId, id);
    if (now >= runMs) return { ...detail, transcript: { state: "ready" } };
    return {
      ...detail,
      transcript: { state: "transcribing", progress: Math.floor((now / runMs) * 100) },
    };
  };
  const past: Run = { durationMs: 43 * MINUTE, elapsedMs: (43 * MINUTE) / SPEED };
  const ctx: ToolContext = {
    library,
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline({
      jobClock: () => ({ queuedMs: now, runningMs: now }),
      recentRuns: () => [past],
      textSoFar: () => all.filter((s) => s.endMs <= now * SPEED),
    }),
    userId: "alice",
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: 25,
    clock,
  };
  return { ctx, sleeps };
}

/** What a model following `next` does in one turn: call again while it says wait. */
async function turn(ctx: ToolContext) {
  let calls = 1;
  let answer = await toolHandlers.get_video_status(ctx, { video_id: "v1" });
  while (answer.structured.next === "wait" && calls < 20) {
    answer = await toolHandlers.get_video_status(ctx, { video_id: "v1" });
    calls += 1;
  }
  return { calls, answer };
}

// 60 minutes take 133 seconds: six calls, one transcribe_video and five more, which with loading
// the tools and the answer are the turn's eight rounds. 80 minutes would need eight calls.
test.each([
  [10, "read", 1],
  [30, "read", 3],
  [45, "read", 4],
  [60, "read", 6],
  [80, "later", 1],
  [120, "later", 1],
] as const)(
  "a %i-minute video ends the waiting within the turn: %s after %i call(s)",
  async (minutes, next, calls) => {
    const { ctx } = transcription(minutes);
    const done = await turn(ctx);
    expect({ next: done.answer.structured.next, calls: done.calls }).toEqual({ next, calls });
    expect(done.calls).toBeLessThanOrEqual(1 + WAITS_AHEAD);
  },
);

test("a video too long for the turn: what is recognised so far, said for what it is, and when the rest will be", async () => {
  const { ctx, sleeps } = transcription(90);
  const { answer } = await turn(ctx);
  // The call held on to its end, and 25 seconds at 27 a second recognised 11:15.
  expect(sleeps).toHaveLength(25);
  expect(answer.structured).toMatchObject({
    next: "later",
    eta_basis: "history",
    transcript: null,
    text_so_far: { to_seconds: 674.5, recognized_to_seconds: 674.5 },
  });
  expect(mcpTools.get_video_status.output.safeParse(answer.structured).success).toBe(true);
  const text = answer.text;
  expect(text).toContain(
    "# 视频 v1 — 已经识别出来的部分（从 00:00 起；已识别到 11:14，全长 1:30:00）",
  );
  expect(text).toContain("转录还没完成，这不是完整原文");
  expect(text).toContain(
    "[00:00](https://www.bilibili.com/video/BV1v1xxxxxxx?t=0) 第 0 句，讲到第 0 分钟的内容。",
  );
  expect(text).toContain("第 134 句");
  expect(text).not.toContain("第 135 句");
  const step = text.split("\n").at(-1) ?? "";
  expect(step).toContain(
    "下一步：上面是已经识别出来的前 11:14（不是完整原文）：用户的问题这部分能回答的，就先据此回答，并说明只依据到 11:14；然后告诉用户全部转完大约还要 ",
  );
  expect(step).not.toContain("get_transcript 接着读");
  expect(step).toContain("这一轮不要再等");
  expect(step).not.toContain("现在就");
});

test("more recognised than one page: the answer says how far recognition is, and get_transcript reads on without waiting", async () => {
  // Five minutes in, at 27 a second: over two hours of a four-hour video recognised, and nearly
  // four minutes still to go.
  const { ctx } = transcription(240);
  await (ctx.clock as WaitClock).sleep(300_000);
  const answer = await toolHandlers.get_video_status(ctx, { video_id: "v1", wait_seconds: 0 });
  expect(answer.structured.next).toBe("later");
  const shown = answer.structured.text_so_far;
  expect(shown?.recognized_to_seconds).toBe(8_099.5);
  expect(shown?.to_seconds).toBeLessThan(shown?.recognized_to_seconds ?? 0);
  expect(answer.text).toContain("已识别到 2:14:59，全长 4:00:00");
  // About one page of transcript, like get_transcript's.
  const block = answer.text.slice(answer.text.indexOf("# 视频 v1 — 已经识别出来的部分"));
  expect(block.length).toBeLessThan(9_000);
  const next = /from_seconds=(\d+(?:\.\d+)?)）；然后/.exec(
    answer.text.split("\n").at(-1) ?? "",
  )?.[1];
  expect(answer.text.split("\n").at(-1)).toContain(
    `已识别的部分还有，要看后面的用 get_transcript 接着读（video_id: \`v1\`，from_seconds=${next}）`,
  );

  // Reading on: the next page of what is recognised, said to be that, with no revision.
  const page = await toolHandlers.get_transcript(
    ctx,
    mcpTools.get_transcript.input.parse({ video_id: "v1", from_seconds: Number(next) }),
  );
  expect(page.structured).toMatchObject({
    transcript_revision: null,
    origin: null,
    text_so_far: { recognized_to_seconds: 8_099.5 },
  });
  expect(page.structured.paragraphs[0]?.start_seconds).toBe(Number(next));
  expect(page.text).toStartWith("# 视频 v1 — 已经识别出来的部分（从 ");
  expect(page.text).toContain("转录还没完成，这不是完整原文");
  expect(mcpTools.get_transcript.output.safeParse(page.structured).success).toBe(true);

  // Past what is recognised: said so, and where it has got to.
  const ahead = await toolHandlers.get_transcript(
    ctx,
    mcpTools.get_transcript.input.parse({ video_id: "v1", from_seconds: 9_000 }),
  );
  expect(ahead.text).toBe(
    "「视频 v1」这一段还没识别出来：转录还没完成，已识别到 2:14:59，全长 4:00:00。",
  );
});

test("before anything is recognised, get_transcript still says the transcript is not ready", async () => {
  const { ctx } = transcription(180);
  const said = await toolHandlers
    .get_transcript(ctx, mcpTools.get_transcript.input.parse({ video_id: "v1" }))
    .then(
      () => "answered",
      (error: Error) => error.message,
    );
  expect(said).toContain("的转录还没好");
});

test("a video that already has a transcript and is being made again shows none of the new attempt's text", async () => {
  const { ctx } = transcription(90, {
    transcriptInfo: {
      origin: "asr",
      engine: "dashscope/x",
      segmentCount: 720,
      revision: 1,
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  });
  const { answer } = await turn(ctx);
  expect(answer.structured.next).toBe("later");
  expect(answer.structured.text_so_far).toBeUndefined();
  expect(answer.text).not.toContain("已经识别出来的部分");
});

test("a long transcript that is ready: the first page says to say how far it was read when not all of it was", async () => {
  const { ctx } = transcription(60);
  (ctx.clock as WaitClock).sleep(10 * MINUTE);
  const { answer } = await turn(ctx);
  expect(answer.structured.next).toBe("read");
  expect(answer.text.split("\n").at(-1)).toContain(
    "没读完全文就回答时，要说明只依据到哪个时间点。",
  );
});

test("the text so far is read from the worker's table, for the video's owner only", async () => {
  const server = testServer();
  try {
    for (const id of ["alice", "bob"]) {
      server.db
        .insert(user)
        .values({ id, name: id, email: `${id}@example.test` })
        .run();
    }
    recordHeartbeat(server.db, "w");
    const at = new Date();
    insertVideo(server.db, {
      id: "v1",
      userId: "alice",
      platform: "web",
      title: "讲座",
      durationMs: 60 * MINUTE,
      createdAt: at,
      updatedAt: at,
    });
    const jobId = enqueueJob(server.db, { videoId: "v1", userId: "alice", kind: "transcribe" });
    claimNextJob(server.db, "w", 90_000);
    const run = beginTextSoFar(server.db, jobId, "w") as number;
    const said = [
      { startMs: 0, endMs: 4_000, text: "大家好。" },
      { startMs: 4_000, endMs: 9_000, text: "今天讲时间管理。" },
    ];
    expect(appendTextSoFar(server.db, { jobId, workerId: "w", run, from: 0 }, said)).toBe(true);
    const pipeline = dbPipeline(server.db);
    expect(pipeline.textSoFar("alice", "v1").map((s) => [s.startMs, s.endMs, s.text])).toEqual([
      [0, 4_000, "大家好。"],
      [4_000, 9_000, "今天讲时间管理。"],
    ]);
    expect(pipeline.textSoFar("bob", "v1")).toEqual([]);
  } finally {
    server.cleanup();
  }
});
