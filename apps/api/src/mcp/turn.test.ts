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
import { type ProgressLog, type Run, SERIES_GAP_MS, WAITS_AHEAD, type WaitClock } from "./wait";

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
    waitSeries: new Map(),
  };
  return { ctx, sleeps };
}

/**
 * A 10-minute video whose transcription shows `progressAt(seconds)` (null once it is ready), with
 * a server that remembers progress across calls the way the endpoint does.
 */
function profile(progressAt: (seconds: number) => number | null) {
  let now = 0;
  const clock: WaitClock = {
    now: () => now,
    async sleep(ms) {
      now += ms;
    },
  };
  const all = sentences(10 * MINUTE);
  const library = fakeLibrary([
    fakeVideo("alice", "v1", { durationMs: 10 * MINUTE, notes: { state: "waiting" } }, all),
  ]);
  const read = library.getVideo.bind(library);
  library.getVideo = async (userId, id) => {
    const detail = await read(userId, id);
    const progress = progressAt(now / 1000);
    return progress === null
      ? { ...detail, transcript: { state: "ready" } }
      : { ...detail, transcript: { state: "transcribing", progress } };
  };
  const progressLog: ProgressLog = new Map();
  const ctx: ToolContext = {
    library,
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline({
      jobClock: () => ({ queuedMs: now, runningMs: now }),
      recentRuns: () => [{ durationMs: 43 * MINUTE, elapsedMs: (43 * MINUTE) / SPEED }],
    }),
    userId: "alice",
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: 25,
    clock,
    progressLog,
    waitSeries: new Map(),
  };
  return { ctx, progressLog };
}

test("progress stuck at 95% is not promised seconds call after call: past its promise it is late", async () => {
  // 95% after 20 seconds, and then nothing for five minutes (a chunk in its retries).
  const { ctx } = profile((t) => (t < 300 ? Math.min(95, Math.floor(t * 5)) : null));
  const { calls, answer } = await turn(ctx);
  expect(calls).toBe(3);
  expect(answer.structured).toMatchObject({ next: "later", eta_basis: "recheck" });
  const step = answer.text.split("\n").at(-1) ?? "";
  expect(step).toContain("比平时久，估不出还要多久");
  expect(step).not.toContain("现在就再调用");
});

test("a job slower than its first promise but still moving is waited for to the end", async () => {
  // Half in 10 seconds, the other half in 100 more: every reading moves on.
  const { ctx } = profile((t) =>
    t >= 110 ? null : Math.floor(t < 10 ? t * 5 : 50 + (t - 10) / 2),
  );
  const { calls, answer } = await turn(ctx);
  expect(answer.structured.next).toBe("read");
  expect(calls).toBe(5);
});

test("a promise is about one attempt: a new one starts with a clean slate", async () => {
  const { ctx, progressLog } = profile(() => 95);
  await (ctx.clock as WaitClock).sleep(200_000);
  // An earlier attempt was at 95% at 500 seconds, promised by 100: this one is 200 seconds in.
  progressLog.set("alice:v1:transcribing", { progress: 95, endAge: 100, lastAge: 500 });
  const first = await toolHandlers.get_video_status(ctx, { video_id: "v1", wait_seconds: 0 });
  expect(first.structured).toMatchObject({ next: "wait", eta_basis: "progress" });
});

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

/** A video that stays as `state` for as long as the test goes on. */
function stuckAs(state: VideoDetail["transcript"], durationMs: number | null = 60 * MINUTE) {
  const { ctx } = profile(() => 0);
  const library = fakeLibrary([
    fakeVideo("alice", "v1", { durationMs, transcript: state, notes: { state: "waiting" } }),
  ]);
  return { ...ctx, library };
}

test.each([
  [
    "queued for five minutes, second in line",
    { state: "queued", position: 2 },
    "排在第 2 位，前面还有 1 个视频",
  ],
  ["fetching a video of unknown size", { state: "fetching" }, "正在获取音频，这一轮等不到它转完了"],
  ["stuck at 10%", { state: "transcribing", progress: 10 }, "转录中 10%，这一轮等不到它转完了"],
] as const)(
  "%s: no more calls than the turn has, then later with what is known",
  async (_, state, says) => {
    const ctx = stuckAs(state, state.state === "fetching" ? null : 60 * MINUTE);
    const { calls, answer } = await turn(ctx);
    expect(calls).toBe(1 + WAITS_AHEAD);
    expect(answer.structured).toMatchObject({
      next: "later",
      eta_seconds: 180,
      eta_basis: "recheck",
    });
    expect(answer.text.split("\n").at(-1)).toContain(says);
  },
);

test("asked again after a pause, a fresh turn has its whole budget; right away, the same turn goes on", async () => {
  const ctx = stuckAs({ state: "queued", position: 2 });
  await turn(ctx);
  const clock = ctx.clock as WaitClock;
  // A moment later (the model calling once more in the same turn): nothing left to wait with.
  await clock.sleep(10_000);
  const same = await toolHandlers.get_video_status(ctx, { video_id: "v1" });
  expect(same.structured.next).toBe("later");
  // The person asks again later: one call of a new turn, held on for as usual.
  await clock.sleep(SERIES_GAP_MS + 1_000);
  const fresh = await toolHandlers.get_video_status(ctx, { video_id: "v1" });
  expect(fresh.structured.next).toBe("wait");
});

test("pasting the link of a video still being made, again and again in one turn, gets no fresh budget", async () => {
  const ctx = stuckAs({ state: "queued", position: 2 });
  const paste = () =>
    toolHandlers.transcribe_video(ctx, { url: "https://www.bilibili.com/video/BV1v1xxxxxxx" });
  const answers: string[] = [];
  for (let calls = 0; calls < 9; calls++) {
    const answer = await paste();
    answers.push(answer.structured.next);
    if (answer.structured.next !== "wait") break;
  }
  expect(answers).toEqual(["wait", "wait", "wait", "wait", "wait", "later"]);
  // After a pause it is a new request, with the whole budget again.
  await (ctx.clock as WaitClock).sleep(SERIES_GAP_MS + 1_000);
  expect((await paste()).structured).toMatchObject({ reused: true, next: "wait" });
});

test("a paste that queues the video again is a new request even right away", async () => {
  const ctx = stuckAs({ state: "queued", position: 2 });
  await turn(ctx);
  // This call put the video back in the queue (it had failed): a request of its own.
  ctx.pipeline = { ...ctx.pipeline, requeuedMs: () => 0 };
  const again = await toolHandlers.transcribe_video(ctx, {
    url: "https://www.bilibili.com/video/BV1v1xxxxxxx",
  });
  expect(again.structured).toMatchObject({ resubmitted: true, next: "wait" });
});
