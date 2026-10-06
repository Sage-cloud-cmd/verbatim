import { describe, expect, test } from "bun:test";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import {
  type JobErrorCode,
  type McpToolName,
  mcpTools,
  type TranscriptState,
} from "@verbatim/contract";
import type { Library } from "@verbatim/core";
import { user } from "@verbatim/db";
import { apiConfig } from "../config";
import { testServer } from "../testing";
import { type FakeVideo, fakeLibrary, fakeTokens, fakeVideo, noUploadLinks } from "./fake-library";
import { mcpEndpoint } from "./index";
import { etaText } from "./text";
import { type ToolContext, toolHandlers } from "./tools";
import { awaitTranscript, systemClock, WaitAborted, type WaitClock } from "./wait";

// Nothing here really waits: the clock only moves when the code under test sleeps on it, or when
// a test says that something else took time (`pass`).

function fakeClock() {
  let now = 0;
  const sleeps: number[] = [];
  const clock: WaitClock = {
    now: () => now,
    async sleep(ms) {
      sleeps.push(ms);
      now += ms;
    },
  };
  const pass = (ms: number) => {
    now += ms;
  };
  return { clock, sleeps, pass };
}

const transcribing = (progress: number): TranscriptState => ({ state: "transcribing", progress });
const failed: TranscriptState = { state: "failed", error: { code: "asr_failed", detail: null } };
const MINUTE = 60_000;

/** A video whose transcript moves one step of `script` each time it is read, then stays. */
function scripted(
  script: TranscriptState[],
  { owner = "alice", id = "v1", durationMs = (10 * MINUTE) as number | null } = {},
): FakeVideo {
  const video = fakeVideo(owner, id, {
    durationMs,
    transcript: script[0] ?? { state: "ready" },
    notes: { state: "waiting" },
  });
  video.script = [...script];
  return video;
}

/** The tools called directly, as alice, over a clock that records how long they waited. */
function scene(videos: FakeVideo[], defaultWaitSeconds = 25) {
  const { clock, sleeps, pass } = fakeClock();
  const library = fakeLibrary(videos);
  const reads: string[] = [];
  const getVideo = library.getVideo.bind(library);
  library.getVideo = async (userId, id) => {
    reads.push(id);
    return getVideo(userId, id);
  };
  const submitted: string[] = [];
  const submit = library.submit.bind(library);
  library.submit = async (userId, request) => {
    submitted.push(request.kind === "url" ? request.url : request.kind);
    return submit(userId, request);
  };
  const ctx: ToolContext = {
    library,
    uploadLinks: noUploadLinks,
    userId: "alice",
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds,
    clock,
  };
  const status = async (wait_seconds?: number) => {
    const result = await toolHandlers.get_video_status(ctx, { video_id: "v1", wait_seconds });
    const { next, eta_seconds, video } = result.structured;
    return {
      next,
      eta_seconds,
      state: video.transcript.state,
      waited: sleeps.length,
      lastLine: result.text.split("\n").at(-1) ?? "",
    };
  };
  return { ctx, library, sleeps, pass, reads, submitted, status };
}

describe("holding on for the transcript", () => {
  test("answers read at the poll that sees the transcript ready, not at the deadline", async () => {
    const { status, sleeps } = scene([
      scripted([transcribing(50), transcribing(60), { state: "ready" }]),
    ]);
    const result = await status();
    expect({ ...result, sleeps }).toMatchObject({
      next: "read",
      eta_seconds: 0,
      state: "ready",
      sleeps: [1000, 1000],
    });
    expect(result.lastLine).toContain("get_video_context");
  });

  test("still transcribing at the deadline with a measurable speed: wait, with the ETA", async () => {
    // 2% a second from 10%: after 10 seconds it is at 30%, and 70% more takes 35 seconds.
    const script = Array.from({ length: 11 }, (_, second) => transcribing(10 + 2 * second));
    const result = await scene([scripted(script)]).status(10);
    expect(result).toMatchObject({
      next: "wait",
      eta_seconds: 35,
      state: "transcribing",
      waited: 10,
    });
    expect(result.lastLine).toContain("约 40 秒");
    expect(result.lastLine).toContain("get_video_status");
    expect(result.lastLine).toContain("`v1`");
  });

  test("a measured ETA beyond three minutes answers later at once", async () => {
    // 1% in 3 seconds at 11%: the other 89% take 267 seconds, 270 rounded up to 5.
    const script = [transcribing(10), transcribing(10), transcribing(10), transcribing(11)];
    const result = await scene([scripted(script)]).status();
    expect(result).toMatchObject({ next: "later", eta_seconds: 270, waited: 3 });
    expect(result.lastLine).toContain("约 5 分钟");
    expect(result.lastLine).not.toContain("get_video_status");
  });

  test("progress watched for under three seconds says nothing about speed", async () => {
    const result = await scene([scripted([transcribing(10), transcribing(20)])]).status(2);
    expect(result).toMatchObject({ next: "wait", eta_seconds: null, waited: 2 });
  });

  test("a retry that starts over is measured from its own start", async () => {
    // Either way it is 3% in the 3 seconds since it began again: 97 seconds more, 100 rounded up.
    const restarted = [transcribing(50), transcribing(60), transcribing(0)];
    const requeued = [transcribing(0), { state: "queued", position: 1 } as const, transcribing(0)];
    for (const [script, deadline] of [
      [restarted, 5],
      [requeued, 5],
    ] as const) {
      const again = [...script, transcribing(1), transcribing(2), transcribing(3)];
      expect(await scene([scripted(again)]).status(deadline)).toMatchObject({
        next: "wait",
        eta_seconds: 100,
        waited: 5,
      });
    }
  });

  test("at 100% and still saving, the ETA is a few seconds rather than the zero of ready", async () => {
    const script = [transcribing(97), transcribing(98), transcribing(99), transcribing(100)];
    expect(await scene([scripted(script)]).status(3)).toMatchObject({
      next: "wait",
      eta_seconds: 5,
      state: "transcribing",
    });
  });

  test("a long video whose speed cannot be measured answers later after the grace period", async () => {
    const long = { durationMs: 30 * MINUTE };
    const result = await scene([scripted([{ state: "fetching" }], long)]).status();
    expect(result).toMatchObject({ next: "later", eta_seconds: null, waited: 10 });
    expect(result.lastLine).toContain("视频时长 30:00");
    expect(result.lastLine).not.toContain("get_video_status");

    // A shorter deadline than the grace period decides the same way, at the deadline.
    expect(await scene([scripted([{ state: "fetching" }], long)]).status(5)).toMatchObject({
      next: "later",
      eta_seconds: null,
      waited: 5,
    });
  });

  test("a short video, or one of unknown length, is waited for until the deadline", async () => {
    for (const durationMs of [10 * MINUTE, null]) {
      const result = await scene([scripted([{ state: "fetching" }], { durationMs })]).status();
      expect(result).toMatchObject({ next: "wait", eta_seconds: null, waited: 25 });
    }
  });

  test("wait_seconds 0 reads once and never sleeps, whatever the default", async () => {
    const short = scene([scripted([transcribing(40), { state: "ready" }])]);
    expect(await short.status(0)).toMatchObject({ next: "wait", eta_seconds: null, waited: 0 });
    expect(short.reads).toEqual(["v1"]);

    const long = scene([scripted([transcribing(40)], { durationMs: 30 * MINUTE })]);
    expect(await long.status(0)).toMatchObject({ next: "later", eta_seconds: null, waited: 0 });
  });

  test("a transcript that fails while the call holds on answers failed with the reason", async () => {
    const result = await scene([scripted([{ state: "fetching" }, failed])]).status();
    expect(result).toMatchObject({ next: "failed", eta_seconds: null, state: "failed", waited: 1 });
    expect(result.lastLine).toContain("语音识别失败");
    expect(result.lastLine).toContain("retry_transcription");
  });

  test("without wait_seconds the call holds on for the configured default", async () => {
    const stuck = () => [scripted([transcribing(40)])];
    expect((await scene(stuck(), 7).status()).waited).toBe(7);
    expect((await scene(stuck(), 7).status(3)).waited).toBe(3);
  });

  test("a cancelled call stops reading within one interval", async () => {
    const controller = new AbortController();
    const video = scripted([transcribing(40)]);
    let reads = 0;
    let sleeps = 0;
    const waiting = awaitTranscript({
      read: async () => {
        reads += 1;
        return video.detail;
      },
      waitSeconds: 240,
      signal: controller.signal,
      clock: {
        now: () => sleeps * 1000,
        async sleep() {
          sleeps += 1;
          if (sleeps === 2) controller.abort();
        },
      },
    });
    await expect(waiting).rejects.toBeInstanceOf(WaitAborted);
    expect(reads).toBe(2);
  });

  test("the real sleep ends the moment the call is cancelled", async () => {
    const controller = new AbortController();
    const started = performance.now();
    const sleeping = systemClock.sleep(30_000, controller.signal);
    controller.abort();
    await sleeping;
    await systemClock.sleep(30_000, controller.signal);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

test("ETAs are said in tens of seconds up to a minute and a half, then whole minutes, rounded up", () => {
  expect([5, 31, 85, 90, 180, 270].map(etaText)).toEqual([
    "10 秒",
    "40 秒",
    "90 秒",
    "2 分钟",
    "3 分钟",
    "5 分钟",
  ]);
});

describe("transcribe_video takes the link out of share text", () => {
  test("only the bare link is submitted", async () => {
    const { ctx, submitted } = scene([]);
    const result = await toolHandlers.transcribe_video(ctx, {
      url: "【线性代数的本质-哔哩哔哩】 https://www.bilibili.com/video/BV1zzzzzzzzz 复制此链接，打开哔哩哔哩",
      wait_seconds: 0,
    });
    expect(submitted).toEqual(["https://www.bilibili.com/video/BV1zzzzzzzzz"]);
    expect(result.structured).toMatchObject({
      reused: false,
      next: "wait",
      video: { source_url: "https://www.bilibili.com/video/BV1zzzzzzzzz" },
    });
  });

  test("a link the server cannot fetch is looked up bare, and found when the library has it", async () => {
    const page = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const video = scripted([{ state: "ready" }]);
    video.detail = { ...video.detail, platform: "youtube", sourceUrl: page };
    const { ctx, submitted } = scene([video]);
    const result = await toolHandlers.transcribe_video(ctx, {
      url: `分享一个视频，看看【作品】${page}，好看`,
    });
    expect(result.structured).toMatchObject({ reused: true, next: "read" });
    expect(submitted).toEqual([]);
  });

  test("a Douyin share text is submitted and queued, like a link from Bilibili", async () => {
    const server = testServer();
    try {
      server.db.insert(user).values({ id: "alice", name: "alice", email: "a@example.test" }).run();
      const handle = mcpEndpoint({
        library: server.library,
        tokens: fakeTokens({ "alice-token": "alice" }),
        uploadLinks: server.uploadLinks.owner,
        publicOrigin: "https://v.example.test",
        defaultWaitSeconds: 0,
      });
      const page = "https://www.douyin.com/video/7400000000000000001";
      const { json } = await rpc(handle, "transcribe_video", {
        url: `7.94 复制打开抖音，看看【作品】${page}，好看`,
      });
      expect(json?.result.isError).toBeFalsy();
      expect(json?.result.structuredContent).toMatchObject({
        next: "wait",
        reused: false,
        video: {
          platform: "douyin",
          source_url: page,
          transcript: { state: "queued", position: 1 },
        },
      });
    } finally {
      server.cleanup();
    }
  });

  test("text without a link is a tool error and nothing is submitted or looked up", async () => {
    const { library, submitted } = scene([]);
    const lookups: string[] = [];
    library.lookup = async (_userId, pageUrl) => {
      lookups.push(pageUrl);
      return null;
    };
    const handle = endpointOver(library);
    const result = await rpc(handle, "transcribe_video", { url: "线性代数 特征值，没有链接" });
    expect(result.json?.result).toMatchObject({ isError: true });
    expect(result.json?.result.structuredContent).toBeUndefined();
    expect(result.json?.result.content[0]?.text).toContain("没有在这段文字里找到视频链接");
    expect({ submitted, lookups }).toEqual({ submitted: [], lookups: [] });
  });
});

describe("a Douyin video the server could not fetch", () => {
  const PAGE = "https://www.douyin.com/video/7400000000000000001";
  /** A video of `platform` whose transcript fails with `code` while the call holds on. */
  function failing(platform: "douyin" | "bilibili", code: JobErrorCode) {
    const error = { code, detail: "这条抖音视频不公开或已被删除" };
    const video = scripted([{ state: "fetching" }, { state: "failed", error }]);
    video.detail = { ...video.detail, platform, sourceUrl: PAGE };
    return video;
  }

  test.each(["download_failed", "source_unavailable"] as const)(
    "%s: the next step gives the reason and offers an upload link",
    async (code) => {
      const result = await scene([failing("douyin", code)]).status();
      expect(result).toMatchObject({ next: "failed", state: "failed" });
      expect(result.lastLine).toContain("这条抖音视频不公开或已被删除");
      expect(result.lastLine).toContain("create_upload_link");

      const { ctx } = scene([failing("douyin", code)]);
      const submitted = await toolHandlers.transcribe_video(ctx, { url: PAGE });
      expect(submitted.structured.next).toBe("failed");
      expect(submitted.text.split("\n").at(-1)).toBe(result.lastLine);
    },
  );

  test("an image post, its other failures, and the same failure on another platform do not", async () => {
    for (const video of [
      // An image post has no video to save and upload: the reason is all there is to say.
      failing("douyin", "source_unsupported"),
      failing("douyin", "asr_failed"),
      failing("bilibili", "download_failed"),
    ]) {
      const result = await scene([video]).status();
      expect(result).toMatchObject({ next: "failed", state: "failed" });
      expect(result.lastLine).toContain("retry_transcription");
      expect(result.lastLine).not.toContain("create_upload_link");
    }
  });
});

describe("transcribe_video as a whole", () => {
  const NEW_LINK = "https://www.bilibili.com/video/BV1zzzzzzzzz";

  /** A new link whose submitting takes `submitMs`, and whose transcript then follows `script`. */
  function submitting(submitMs: number, script: TranscriptState[], defaultWaitSeconds = 25) {
    const videos: FakeVideo[] = [];
    const made = scene(videos, defaultWaitSeconds);
    const submit = made.library.submit.bind(made.library);
    made.library.submit = async (userId, request) => {
      made.pass(submitMs);
      const response = await submit(userId, request);
      const video = videos.at(-1);
      if (video) video.script = [...script];
      return response;
    };
    const transcribe = async (wait_seconds?: number) => {
      const result = await toolHandlers.transcribe_video(made.ctx, { url: NEW_LINK, wait_seconds });
      const slept = made.sleeps.reduce((sum, ms) => sum + ms, 0);
      return { ...result.structured, slept, firstLine: result.text.split("\n")[0] ?? "" };
    };
    return { ...made, transcribe };
  }
  const queued: TranscriptState = { state: "queued", position: 1 };

  test("the time submitting took comes out of the wait", async () => {
    // 4.5 of the 10 seconds went on submitting: 5.5 are left to hold on.
    const asked = submitting(4_500, [queued]);
    expect(await asked.transcribe(10)).toMatchObject({ next: "wait", reused: false, slept: 5_500 });

    // The same when the budget is the server's default.
    const byDefault = submitting(4_500, [queued], 7);
    expect(await byDefault.transcribe()).toMatchObject({ next: "wait", slept: 2_500 });
  });

  test("submitting that used up the budget leaves one reading and no sleep", async () => {
    const over = submitting(12_000, [queued, { state: "ready" }]);
    expect(await over.transcribe(10)).toMatchObject({ next: "wait" });
    expect(over.sleeps).toEqual([]);
    expect(over.reads).toHaveLength(1);
  });

  test("the first line says what happened to the video in this call", async () => {
    const script = [queued, transcribing(50), { state: "ready" } as const];
    const finished = await submitting(0, script).transcribe();
    expect(finished).toMatchObject({ next: "read", reused: false });
    expect(finished.firstLine).toStartWith("已转录完成：");

    const still = await submitting(0, script).transcribe(1);
    expect(still).toMatchObject({ next: "wait", reused: false });
    expect(still.firstLine).toStartWith("已提交转录：");

    // Already in the library and ready: reused, not transcribed by this call.
    const video = scripted([{ state: "ready" }]);
    const had = await toolHandlers.transcribe_video(scene([video]).ctx, {
      url: video.detail.sourceUrl ?? "",
    });
    expect(had.structured).toMatchObject({ next: "read", reused: true });
    expect(had.text.split("\n")[0]).toStartWith("这个视频已经在库里，直接复用：");
  });
});

// ---------------------------------------------------------------- over HTTP

type RpcMessage = {
  id?: number;
  method?: string;
  params?: { progressToken: unknown; progress: number; total: number; message: string };
  result: {
    content: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
};

function endpointOver(library: Library, defaultWaitSeconds = 25, clock = fakeClock().clock) {
  return mcpEndpoint({
    library,
    tokens: fakeTokens({ "alice-token": "alice" }),
    uploadLinks: noUploadLinks,
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds,
    clock,
  });
}

const RPC_ID = 41;

function legacyRequest(
  name: string,
  args: Record<string, unknown>,
  options: { progressToken?: string | number; accept?: string; signal?: AbortSignal } = {},
): Request {
  const meta = options.progressToken === undefined ? {} : { progressToken: options.progressToken };
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer alice-token",
      "content-type": "application/json",
      accept: options.accept ?? "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: RPC_ID,
      method: "tools/call",
      params: { name, arguments: args, _meta: meta },
    }),
    signal: options.signal,
  });
}

/** The response as a client sees it: one JSON body, or the messages of an event stream in order. */
async function received(response: Response) {
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("text/event-stream")) {
    return { type, json: (await response.json()) as RpcMessage, events: [] as RpcMessage[] };
  }
  const events = (await response.text())
    .split("\n\n")
    .map((frame) => frame.split("\n").find((line) => line.startsWith("data: ")))
    .filter((line) => line !== undefined)
    .map((line) => JSON.parse(line.slice("data: ".length)) as RpcMessage);
  return { type, json: undefined, events };
}

async function rpc(
  handle: (request: Request) => Promise<Response>,
  name: string,
  args: Record<string, unknown>,
  options: Parameters<typeof legacyRequest>[2] = {},
) {
  const response = await handle(legacyRequest(name, args, options));
  expect(response.status).toBe(200);
  return received(response);
}

const whole: TranscriptState[] = [
  { state: "queued", position: 2 },
  { state: "queued", position: 1 },
  { state: "fetching" },
  transcribing(0),
  transcribing(40),
  transcribing(40),
  transcribing(80),
  { state: "ready" },
];

describe("progress for a 2025-era client (DeepTutor)", () => {
  test("a call with a progress token is answered as a stream: progress first, then the result", async () => {
    const video = scripted(whole);
    const handle = endpointOver(fakeLibrary([video]));
    const { type, events } = await rpc(
      handle,
      "transcribe_video",
      { url: video.detail.sourceUrl },
      { progressToken: "tok-7" },
    );
    expect(type).toContain("text/event-stream");

    const progress = events.slice(0, -1);
    expect(progress.map((event) => event.method)).toEqual(
      progress.map(() => "notifications/progress"),
    );
    expect(progress.map((event) => event.params?.progressToken)).toEqual(
      progress.map(() => "tok-7"),
    );
    expect(progress.map((event) => event.params?.total)).toEqual(progress.map(() => 100));
    // One per visible change: a state, a place in the queue, a higher percentage. The repeated
    // 40% says nothing new and is not sent.
    expect(progress.map((event) => [event.params?.message, event.params?.progress])).toEqual([
      ["已收到：《视频 v1》（时长 10:00）", 0],
      ["排队中（第 2 位）", 0],
      ["排队中（第 1 位）", 0],
      ["正在获取音频", 1],
      ["转录中", 2],
      ["转录中", 40],
      ["转录中", 80],
      ["转录已完成", 100],
    ]);

    const last = events.at(-1);
    expect(last?.id).toBe(RPC_ID);
    expect(last?.result.structuredContent).toMatchObject({ next: "read", reused: true });
    expect(mcpTools.transcribe_video.output.safeParse(last?.result.structuredContent).success).toBe(
      true,
    );
  });

  test("a link only just submitted is acknowledged without the title it does not have yet", async () => {
    const server = testServer();
    try {
      server.db.insert(user).values({ id: "alice", name: "alice", email: "a@example.test" }).run();
      const handle = mcpEndpoint({
        library: server.library,
        tokens: fakeTokens({ "alice-token": "alice" }),
        uploadLinks: server.uploadLinks.owner,
        publicOrigin: "https://v.example.test",
        defaultWaitSeconds: 0,
      });
      const { events } = await rpc(
        handle,
        "transcribe_video",
        { url: "看看这个 https://www.bilibili.com/video/BV1ab411c7d9 讲得不错" },
        { progressToken: 1 },
      );
      expect(events.slice(0, -1).map((event) => event.params?.message)).toEqual([
        "已收到链接",
        "排队中（第 1 位）",
      ]);
      expect(events.at(-1)?.result.structuredContent).toMatchObject({
        next: "wait",
        eta_seconds: null,
        reused: false,
        video: { source_url: "https://www.bilibili.com/video/BV1ab411c7d9" },
      });
    } finally {
      server.cleanup();
    }
  });

  test("the figure never goes down and stays within 2 of the real percentage", async () => {
    const script = [
      transcribing(1),
      transcribing(30),
      { state: "queued", position: 1 } as const,
      transcribing(5),
      transcribing(31),
      { state: "ready" } as const,
    ];
    const handle = endpointOver(fakeLibrary([scripted(script)]));
    const { events } = await rpc(
      handle,
      "get_video_status",
      { video_id: "v1" },
      { progressToken: 3 },
    );
    const sent = events.slice(0, -1).map((event) => event.params);
    expect(sent.map((params) => params?.progressToken)).toEqual(sent.map(() => 3));
    expect(sent.map((params) => [params?.message, params?.progress])).toEqual([
      ["转录中", 2],
      ["转录中", 30],
      // Started over after a retry: the stage is reported, the figure waits to be passed.
      ["排队中（第 1 位）", 30],
      ["转录中", 30],
      ["转录中", 31],
      ["转录已完成", 100],
    ]);
    expect(sent.some((params) => params?.message.includes("%"))).toBe(false);
  });

  test("without a progress token the answer is one JSON body, as before", async () => {
    const video = scripted(whole);
    const handle = endpointOver(fakeLibrary([video]));
    const { type, json } = await rpc(handle, "transcribe_video", { url: video.detail.sourceUrl });
    expect(type).toContain("application/json");
    expect(json?.id).toBe(RPC_ID);
    expect(json?.result.structuredContent).toMatchObject({ next: "read", reused: true });
  });

  test("only the waiting tools stream, and only to a client that reads streams", async () => {
    const handle = endpointOver(fakeLibrary([scripted(whole)]));
    const other = await rpc(handle, "list_videos", {}, { progressToken: "tok-7" });
    expect(other.type).toContain("application/json");
    expect(other.json?.result.isError).toBeFalsy();

    const jsonOnly = await rpc(
      handle,
      "get_video_status",
      { video_id: "v1" },
      { progressToken: "tok-7", accept: "application/json" },
    );
    expect(jsonOnly.type).toContain("application/json");
    expect(jsonOnly.json?.result.structuredContent).toMatchObject({ next: "read" });
  });

  test("a client that gives up on the stream ends the wait", async () => {
    // Before reading anything, and after: the two ways a stream learns its reader has left.
    for (const readFirst of [false, true]) {
      const { handle, seen, asleep } = heldOpen();
      const response = await handle(
        legacyRequest("get_video_status", { video_id: "v1" }, { progressToken: 1 }),
      );
      const reader = readFirst ? await streamOf(response) : undefined;
      await asleep();
      await (reader ?? response.body)?.cancel();
      expect({ readFirst, aborted: seen.aborted }).toEqual({ readFirst, aborted: true });
    }
  });

  test("a client that drops the connection ends the wait and the stream", async () => {
    const { handle, seen, asleep } = heldOpen();
    const client = new AbortController();
    const reader = await streamOf(
      await handle(
        legacyRequest(
          "get_video_status",
          { video_id: "v1" },
          { progressToken: 1, signal: client.signal },
        ),
      ),
    );
    await asleep();
    client.abort();
    expect(seen.aborted).toBe(true);
    // The stream ends rather than hanging: reading it to the end returns.
    while (!(await reader.read()).done);
  });

  test("a client that drops the connection ends a wait answered in JSON too", async () => {
    const { handle, seen, asleep } = heldOpen();
    const client = new AbortController();
    const answer = handle(
      legacyRequest("get_video_status", { video_id: "v1" }, { signal: client.signal }),
    );
    await asleep();
    client.abort();
    expect(seen.aborted).toBe(true);
    expect((await answer).status).toBe(499);
  });
});

/** A call that would hold on forever: its sleep only ends when the call is cancelled. */
function heldOpen() {
  const seen = { sleeping: false, aborted: false };
  const clock: WaitClock = {
    now: () => 0,
    sleep: (_ms, signal) =>
      new Promise<void>((resolve) => {
        const end = () => {
          seen.aborted = true;
          resolve();
        };
        seen.sleeping = true;
        if (signal?.aborted) end();
        else signal?.addEventListener("abort", end, { once: true });
      }),
  };
  const handle = endpointOver(fakeLibrary([scripted([transcribing(40)])]), 240, clock);
  /** Resolves once the call is holding on, asleep between two readings. */
  const asleep = async () => {
    while (!seen.sleeping) await Bun.sleep(0);
    expect(seen.aborted).toBe(false);
  };
  return { handle, seen, asleep };
}

/** The body of a streamed answer, after its first progress notification has arrived. */
async function streamOf(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("the response has no body");
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toContain("notifications/progress");
  return reader;
}

describe("progress for a 2026-07-28 client", () => {
  function modernRequest(progressToken?: number, signal?: AbortSignal): Request {
    return new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer alice-token",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "get_video_status",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: RPC_ID,
        method: "tools/call",
        params: {
          name: "get_video_status",
          arguments: { video_id: "v1" },
          _meta: {
            [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
            [CLIENT_INFO_META_KEY]: { name: "test", version: "1" },
            [CLIENT_CAPABILITIES_META_KEY]: {},
            ...(progressToken === undefined ? {} : { progressToken }),
          },
        },
      }),
      signal,
    });
  }
  const script = [transcribing(10), transcribing(60), { state: "ready" } as const];

  test("a progress token turns the answer into a stream that ends with the result", async () => {
    const handle = endpointOver(fakeLibrary([scripted(script)]));
    const { type, events } = await received(await handle(modernRequest(5)));
    expect(type).toContain("text/event-stream");
    expect(events.slice(0, -1).map((event) => event.params)).toEqual([
      { progressToken: 5, progress: 10, total: 100, message: "转录中" },
      { progressToken: 5, progress: 60, total: 100, message: "转录中" },
      { progressToken: 5, progress: 100, total: 100, message: "转录已完成" },
    ]);
    expect(events.at(-1)?.id).toBe(RPC_ID);
    expect(events.at(-1)?.result.structuredContent).toMatchObject({ next: "read" });
  });

  test("without a token nothing is sent before the result, so it stays one JSON body", async () => {
    const handle = endpointOver(fakeLibrary([scripted(script)]));
    const { type, json } = await received(await handle(modernRequest()));
    expect(type).toContain("application/json");
    expect(json?.result.structuredContent).toMatchObject({ next: "read" });
  });

  test("a client that drops the connection ends the wait", async () => {
    const { handle, seen, asleep } = heldOpen();
    const client = new AbortController();
    const answer = handle(modernRequest(undefined, client.signal));
    await asleep();
    client.abort();
    expect(seen.aborted).toBe(true);
    expect((await answer).status).toBe(499);
  });
});

describe("over HTTP, whatever the wait decides", () => {
  const long = { durationMs: 30 * MINUTE };
  const slow = [transcribing(10), transcribing(10), transcribing(10), transcribing(11)];
  const steady = Array.from({ length: 26 }, (_, second) => transcribing(10 + 2 * second));
  type Case = [string, TranscriptState[], object, { next: string; eta_seconds: number | null }];
  const cases: Case[] = [
    ["read", [transcribing(90), { state: "ready" }], {}, { next: "read", eta_seconds: 0 }],
    ["wait", steady, {}, { next: "wait", eta_seconds: 20 }],
    ["later with an ETA", slow, {}, { next: "later", eta_seconds: 270 }],
    ["later without one", [{ state: "fetching" }], long, { next: "later", eta_seconds: null }],
    ["failed", [{ state: "fetching" }, failed], {}, { next: "failed", eta_seconds: null }],
  ];
  const tools: McpToolName[] = ["get_video_status", "transcribe_video"];
  for (const [label, script, options, expected] of cases) {
    for (const name of tools) {
      test(`${name} answers ${label} in the contract's shape`, async () => {
        const video = scripted(script, options);
        const handle = endpointOver(fakeLibrary([video]));
        const args =
          name === "get_video_status" ? { video_id: "v1" } : { url: video.detail.sourceUrl };
        const { json } = await rpc(handle, name, args);
        expect(json?.result.isError).toBeFalsy();
        expect(json?.result.structuredContent).toMatchObject(expected);
        expect(mcpTools[name].output.safeParse(json?.result.structuredContent).success).toBe(true);
      });
    }
  }

  test("someone else's video id fails exactly like a missing one, without holding on", async () => {
    const { clock, sleeps } = fakeClock();
    const library = fakeLibrary([scripted([transcribing(40)], { owner: "bob", id: "b1" })]);
    const handle = endpointOver(library, 25, clock);
    const others = await rpc(handle, "get_video_status", { video_id: "b1" });
    const missing = await rpc(handle, "get_video_status", { video_id: "zz" });
    expect(others.json?.result.isError).toBe(true);
    expect(others.json?.result.structuredContent).toBeUndefined();
    expect(others.json?.result.content).toEqual(missing.json?.result.content ?? []);
    expect(others.json?.result.content[0]?.text).toContain("找不到这个视频");
    expect(sleeps).toEqual([]);
  });

  test("the endpoint's default wait is what a call without wait_seconds gets", async () => {
    const { clock, sleeps } = fakeClock();
    const handle = endpointOver(fakeLibrary([scripted([transcribing(40)])]), 7, clock);
    const { json } = await rpc(handle, "get_video_status", { video_id: "v1" });
    expect(json?.result.structuredContent).toMatchObject({ next: "wait" });
    expect(sleeps.length).toBe(7);
  });
});

describe("VERBATIM_MCP_WAIT_SECONDS", () => {
  test("defaults to 25 and accepts 0 to 240", () => {
    expect(apiConfig({}).mcpWaitSeconds).toBe(25);
    expect(apiConfig({ VERBATIM_MCP_WAIT_SECONDS: "100" }).mcpWaitSeconds).toBe(100);
    expect(apiConfig({ VERBATIM_MCP_WAIT_SECONDS: "0" }).mcpWaitSeconds).toBe(0);
    expect(apiConfig({ VERBATIM_MCP_WAIT_SECONDS: "240" }).mcpWaitSeconds).toBe(240);
  });

  test("anything a tool call could not ask for stops startup", () => {
    for (const value of ["241", "-1", "2.5", "soon"]) {
      expect(() => apiConfig({ VERBATIM_MCP_WAIT_SECONDS: value })).toThrow();
    }
  });
});
