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
import {
  claimNextJob,
  enqueueJob,
  finishJob,
  insertVideo,
  jobs,
  recordHeartbeat,
  releaseJob,
  saveTranscript,
  user,
} from "@verbatim/db";
import { apiConfig } from "../config";
import { testServer } from "../testing";
import {
  type FakeVideo,
  fakeLibrary,
  fakePipeline,
  fakeTokens,
  fakeVideo,
  noUploadLinks,
} from "./fake-library";
import { dbPipeline, mcpEndpoint } from "./index";
import type { Pipeline } from "./pipeline";
import { etaText } from "./text";
import { type ToolContext, toolHandlers } from "./tools";
import { awaitTranscript, type Run, systemClock, WaitAborted, type WaitClock } from "./wait";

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
const queued: TranscriptState = { state: "queued", position: 1 };
const MINUTE = 60_000;

/** A finished run: `minutes` of audio recognised in `seconds`. */
const ran = (minutes: number, seconds: number): Run => ({
  durationMs: minutes * MINUTE,
  elapsedMs: seconds * 1000,
});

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

/** What the server knows besides the video, as a test sets it up. */
type Stage = {
  /** Seconds a call holds on when it does not say. */
  wait?: number;
  /** Seconds the job had been queued, or running, when the clock started; null: no job found. */
  age?: number | null;
  /** Finished runs the pace is taken from: the person's own, and everyone's. */
  runs?: { own?: Run[]; site?: Run[] };
  /** Whether a worker is there. */
  alive?: boolean;
  /** Whether the server counts the turn's calls (`WaitSeries`), as the endpoint does. */
  series?: boolean;
};

/** A pipeline over `clock` that answers as the real one would for what `stage` describes. */
function stagedPipeline(clock: WaitClock, stage: Stage): Pipeline {
  return fakePipeline({
    workerAlive: () => stage.alive ?? true,
    jobClock: () => {
      if (stage.age === null) return null;
      const ms = clock.now() + (stage.age ?? 0) * 1000;
      return { queuedMs: ms, runningMs: ms };
    },
    recentRuns: ({ userId, minDurationMs, limit }) =>
      ((userId === null ? stage.runs?.site : stage.runs?.own) ?? [])
        .filter((run) => run.durationMs >= minDurationMs)
        .slice(0, limit),
  });
}

/** The tools called directly, as alice, over a clock that records how long they waited. */
function scene(videos: FakeVideo[], stage: Stage = {}) {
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
    pipeline: stagedPipeline(clock, stage),
    userId: "alice",
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: stage.wait ?? 25,
    clock,
    ...(stage.series ? { waitSeries: new Map() } : {}),
  };
  const status = async (wait_seconds?: number) => {
    const result = await toolHandlers.get_video_status(ctx, { video_id: "v1", wait_seconds });
    const { next, eta_seconds, eta_basis, video } = result.structured;
    return {
      next,
      eta_seconds,
      eta_basis,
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
      eta_basis: null,
      state: "ready",
      sleeps: [1000, 1000],
    });
    expect(result.lastLine).toStartWith("下一步：");
  });

  // A 35-minute video took 75 seconds the last time: 28 seconds of audio a second.
  const runs = { own: [ran(35, 75)] };
  const long = (minutes: number, state: TranscriptState = transcribing(0)) =>
    scripted([state], { durationMs: minutes * MINUTE });

  test("a 35-minute video is waited for when comparable runs took about a minute", async () => {
    // Found 7 seconds in; at the deadline it is 32 in, with 43 of the 75 to go.
    const result = await scene([long(35)], { age: 7, runs }).status();
    expect(result).toMatchObject({
      next: "wait",
      eta_seconds: 45,
      eta_basis: "history",
      state: "transcribing",
      waited: 25,
    });
    expect(result.lastLine).toContain("约 50 秒");
    expect(result.lastLine).toContain("现在就再调用 get_video_status");
    expect(result.lastLine).toContain("`v1`");
  });

  test("a 2-hour video at that pace is more than two waits away: the call holds on to its end, then later with the time to tell", async () => {
    // 7200 seconds at 28 a second are 257; 13 are spent when the call starts, 38 when it ends.
    const result = await scene([long(120)], { age: 13, runs }).status();
    expect(result).toMatchObject({
      next: "later",
      eta_seconds: 220,
      eta_basis: "history",
      waited: 25,
    });
    expect(result.lastLine).toContain("视频时长 2:00:00，大约还要 4 分钟");
    expect(result.lastLine).toContain("告诉用户大约还要 4 分钟");
    expect(result.lastLine).toContain("按视频时长和最近的转录速度估算");
    expect(result.lastLine).not.toContain("现在就");
  });

  test("the same video joined later is judged by how long it has been running", async () => {
    // 100 seconds in, 157 are left: more than two more waits of 25.
    expect(await scene([long(120)], { age: 100, runs }).status(0)).toMatchObject({
      next: "later",
      eta_seconds: 160,
      eta_basis: "history",
    });
    // 210 seconds in, 47 are left: within them, so worth calling again for.
    expect(await scene([long(120)], { age: 210, runs }).status(0)).toMatchObject({
      next: "wait",
      eta_seconds: 50,
      eta_basis: "history",
    });
    // Past the 75 seconds expected of it, but not by much: there is no estimate, only waiting.
    expect(await scene([long(35)], { age: 80, runs }).status(0)).toMatchObject({
      next: "wait",
      eta_seconds: null,
      eta_basis: null,
    });
  });

  test("a length learned while the call holds on is what the end of the call is judged by", async () => {
    // Two readings while the audio is fetched, then the worker has found it to be two hours.
    const video = scripted([{ state: "fetching" }, { state: "fetching" }, transcribing(0)], {
      durationMs: null,
    });
    const { library, status } = scene([video], { age: 5, runs });
    const getVideo = library.getVideo.bind(library);
    library.getVideo = async (userId, id) => {
      const detail = await getVideo(userId, id);
      return detail.transcript.state === "transcribing"
        ? { ...detail, durationMs: 120 * MINUTE }
        : detail;
    };
    // 257 seconds expected, 30 spent when the call ends.
    expect(await status()).toMatchObject({
      next: "later",
      eta_seconds: 230,
      eta_basis: "history",
      waited: 25,
    });
  });

  test("the pace is the fastest of the latest comparable runs, the person's own first", async () => {
    const at = (stage: Stage) => scene([long(60)], stage).status(0);
    // One run held up (6 a second) and one clean (30 a second): an hour takes 2 minutes.
    expect(await at({ runs: { own: [ran(30, 300), ran(30, 60)] } })).toMatchObject({
      next: "wait",
      eta_seconds: 120,
      eta_basis: "history",
    });
    // A one-minute clip says nothing about an hour: everyone's comparable runs are asked.
    expect(await at({ runs: { own: [ran(1, 12)], site: [ran(40, 80)] } })).toMatchObject({
      next: "wait",
      eta_seconds: 120,
      eta_basis: "history",
    });
    // The person's own comparable run counts even when someone else's service was faster.
    expect(await at({ runs: { own: [ran(30, 120)], site: [ran(30, 30)] } })).toMatchObject({
      next: "later",
      eta_seconds: 240,
      eta_basis: "history",
    });
    // Only the latest five: a fast run before them is no longer what the server does.
    const slow = Array.from({ length: 5 }, () => ran(30, 300));
    expect(await at({ runs: { own: [...slow, ran(30, 60)] } })).toMatchObject({
      next: "later",
      eta_seconds: 600,
    });
    // Nobody has transcribed anything comparable: the cautious default, and it says so.
    expect(await at({})).toMatchObject({ next: "later", eta_seconds: 180, eta_basis: "default" });
    const first = await scene([long(120)]).status(0);
    expect(first).toMatchObject({ next: "later", eta_seconds: 360, eta_basis: "default" });
    expect(first.lastLine).toContain(
      "大约还要 6 分钟（服务器上还没有可参考的转录记录，按保守速度估算）",
    );
  });

  test("once a quarter is transcribed the job's own progress speaks too, and the sooner of the two is believed", async () => {
    // History has run out (75 seconds expected, 120 spent); 30% in 120 leaves 280 for the rest.
    const behind = await scene([long(35, transcribing(30))], { age: 120, runs }).status(0);
    expect(behind).toMatchObject({ next: "later", eta_seconds: 280, eta_basis: "progress" });
    expect(behind.lastLine).toContain("大约还要 5 分钟（按这个视频目前的转录进度估算）");

    // History from slower days says 10 minutes, but half is done after 40 seconds.
    const stale = { own: [ran(35, 600)] };
    const half = scene([long(35, transcribing(50))], { age: 40, runs: stale });
    expect(await half.status(0)).toMatchObject({
      next: "wait",
      eta_seconds: 40,
      eta_basis: "progress",
    });
    // A quarter is where it starts: 25% in 40 seconds leaves 120; at 24% history still speaks.
    const quarter = scene([long(35, transcribing(25))], { age: 40, runs: stale });
    expect(await quarter.status(0)).toMatchObject({
      next: "wait",
      eta_seconds: 120,
      eta_basis: "progress",
    });
    const before = scene([long(35, transcribing(24))], { age: 40, runs: stale });
    expect(await before.status(0)).toMatchObject({
      next: "later",
      eta_seconds: 560,
      eta_basis: "history",
    });
    // Progress counts the start-up in with the pace: a quarter of two hours after 61 seconds
    // would mean 183 more, but the last two-hour run took 150 in all. Nobody is sent away.
    const early = scene([long(120, transcribing(25))], { age: 61, runs: { own: [ran(120, 150)] } });
    expect(await early.status(0)).toMatchObject({
      next: "wait",
      eta_seconds: 90,
      eta_basis: "history",
    });
  });

  test("at 100% and still saving, the ETA is a few seconds rather than the zero of ready", async () => {
    const result = await scene([long(10, transcribing(100))], { age: 30 }).status(0);
    expect(result).toMatchObject({ next: "wait", eta_seconds: 5, state: "transcribing" });
  });

  test("a job three minutes past what was expected ends the waiting without an estimate", async () => {
    // A 10-minute video is expected to take 30 seconds here.
    const quick = { own: [ran(10, 30)] };
    const late = await scene([long(10, transcribing(10))], { age: 211, runs: quick }).status();
    expect(late).toMatchObject({
      next: "later",
      eta_seconds: 180,
      eta_basis: "recheck",
      waited: 0,
    });
    expect(late.lastLine).toContain("已经用了约 4 分钟，比平时久，估不出还要多久");
    expect(late.lastLine).toContain("请他大约 3 分钟后再来问");
    expect(late.lastLine).not.toContain("现在就");

    // Progress that would promise ten seconds is not believed from a job this late...
    expect(
      await scene([long(10, transcribing(97))], { age: 211, runs: quick }).status(0),
    ).toMatchObject({ next: "later", eta_seconds: 180, eta_basis: "recheck" });
    // ...but is, one second earlier: 3% more at the pace of the 97% takes some 7 seconds.
    expect(
      await scene([long(10, transcribing(97))], { age: 209, runs: quick }).status(0),
    ).toMatchObject({ next: "wait", eta_seconds: 10, eta_basis: "progress" });
  });

  test("with nothing to say when, a job is waited for as long as the turn has calls for it, and no longer", async () => {
    // Expected after 30 seconds; at 10% nothing says when it ends.
    const quick = { own: [ran(10, 30)] };
    const made = scene([long(10, transcribing(10))], { age: 60, runs: quick, series: true });
    const answers: string[] = [];
    for (let call = 0; call < 8; call++) {
      const result = await made.status();
      answers.push(result.next);
      if (result.next !== "wait") {
        expect(result).toMatchObject({ eta_seconds: 180, eta_basis: "recheck" });
        expect(result.lastLine).toContain("这一轮等不到它转完了，估不出还要多久");
        expect(result.lastLine).not.toContain("比平时久");
        break;
      }
    }
    // The first call and five more: with loading the tools and the answer, the turn's eight.
    expect(answers).toEqual(["wait", "wait", "wait", "wait", "wait", "later"]);
  });

  test("queued, or fetching a video of unknown length, a job is never late for its age: the turn's calls decide", async () => {
    const unknown = { durationMs: null };
    // Even after five minutes (a job put back in the queue counts from its first time) one call
    // is held on for as usual.
    for (const state of [queued, { state: "fetching" } as const]) {
      expect(await scene([scripted([state], unknown)], { age: 300 }).status()).toMatchObject({
        next: "wait",
        eta_seconds: null,
        waited: 25,
      });
    }
    // The sixth call of a turn: what the queue says now, and nothing it cannot know.
    const turn = async (state: TranscriptState) => {
      const made = scene([scripted([state], unknown)], { age: 300, series: true });
      let result = await made.status();
      for (let call = 1; call < 6 && result.next === "wait"; call++) result = await made.status();
      return result;
    };
    const first = await turn(queued);
    expect(first).toMatchObject({ next: "later", eta_seconds: 180, eta_basis: "recheck" });
    expect(first.lastLine).toStartWith(
      "还在排队：排在最前面，等正在转的视频空出位置就开始，估不出什么时候轮到它。下一步：告诉用户还在排队，请他大约 3 分钟后再来问",
    );
    expect(first.lastLine).not.toContain("已经等了");
    const third = await turn({ state: "queued", position: 3 });
    expect(third.lastLine).toStartWith(
      "还在排队：排在第 3 位，前面还有 2 个视频，估不出什么时候轮到它。",
    );
    const fetching = await turn({ state: "fetching" });
    expect(fetching).toMatchObject({ next: "later", eta_basis: "recheck" });
    expect(fetching.lastLine).toContain("正在获取音频，这一轮等不到它转完了");

    // A queued video's length says nothing about when its turn comes.
    expect(await scene([long(120, queued)], { runs }).status(0)).toMatchObject({
      next: "wait",
      eta_seconds: null,
    });
    // Nor does a running one's when its job cannot be found: no figure from the length alone.
    expect(await scene([long(120)], { age: null, runs }).status(0)).toMatchObject({
      next: "wait",
      eta_seconds: null,
      eta_basis: null,
    });
  });

  test("while the audio arrives and the length is unknown, the download's own progress says how long at least", async () => {
    const unknown = { durationMs: null };
    const fetching = (progress: number, age: number) =>
      scene([scripted([{ state: "fetching", progress }], unknown)], { age }).status(0);
    // 40% in 40 seconds: a minute more of download, which the turn can wait for.
    const soon = await fetching(40, 40);
    expect(soon).toMatchObject({ next: "wait", eta_seconds: 60, eta_basis: "download" });
    expect(soon.lastLine).toStartWith(
      "还在处理：正在获取音频（已下载 40%），光下载预计还要约 60 秒。",
    );
    // A quarter in 100 seconds: five minutes more of download alone.
    const slow = await fetching(25, 100);
    expect(slow).toMatchObject({ next: "later", eta_seconds: 300, eta_basis: "download" });
    expect(slow.lastLine).toContain(
      "光下载就还要约 5 分钟（按目前的下载进度估算，还没算下载完以后识别要的时间）。下一步：告诉用户至少还要 5 分钟",
    );
    expect(slow.lastLine).not.toContain("比平时久");
    // Long past three minutes, a download that shows its progress is still not called late...
    expect(await fetching(80, 300)).toMatchObject({ next: "wait", eta_basis: "download" });
    // ...and under a quarter in, nothing is said from it yet.
    expect(await fetching(10, 100)).toMatchObject({ next: "wait", eta_seconds: null });

    // A length known beforehand: history expects the whole hour in 120 seconds, 80 after these
    // 40, but the download alone needs 120 more. The slower is believed.
    const known = scene(
      [scripted([{ state: "fetching", progress: 25 }], { durationMs: 60 * MINUTE })],
      {
        age: 40,
        runs: { own: [ran(30, 60)] },
      },
    );
    expect(await known.status(0)).toMatchObject({ eta_seconds: 120, eta_basis: "download" });
  });

  test("without a worker nothing is waited for: stalled, and the user is sent to the site owner", async () => {
    for (const state of [queued, { state: "fetching" } as const, transcribing(40)]) {
      const result = await scene([scripted([state])], { alive: false }).status();
      expect(result).toMatchObject({
        next: "stalled",
        eta_seconds: null,
        eta_basis: null,
        waited: 0,
      });
      expect(result.lastLine).toContain("转录服务现在没有在运行");
      expect(result.lastLine).toContain("请他联系站长");
      expect(result.lastLine).toContain("也不要重试");
      expect(result.lastLine).not.toContain("现在就");
    }
    // What is already settled does not need one.
    expect(await scene([scripted([{ state: "ready" }])], { alive: false }).status()).toMatchObject({
      next: "read",
    });
    expect(await scene([scripted([failed])], { alive: false }).status()).toMatchObject({
      next: "failed",
    });
  });

  test("wait_seconds 0 reads once and never sleeps, whatever the default", async () => {
    const short = scene([scripted([transcribing(40), { state: "ready" }])]);
    expect(await short.status(0)).toMatchObject({ next: "wait", waited: 0 });
    expect(short.reads).toEqual(["v1"]);
  });

  test("a transcript that fails while the call holds on answers failed with the reason", async () => {
    const result = await scene([scripted([{ state: "fetching" }, failed])]).status();
    expect(result).toMatchObject({ next: "failed", eta_seconds: null, state: "failed", waited: 1 });
    expect(result.lastLine).toContain("语音识别失败");
    expect(result.lastLine).toContain("retry_transcription");
  });

  test("without wait_seconds the call holds on for the configured default", async () => {
    const stuck = () => [scripted([transcribing(40)])];
    expect((await scene(stuck(), { wait: 7 }).status()).waited).toBe(7);
    expect((await scene(stuck(), { wait: 7 }).status(3)).waited).toBe(3);
  });

  test("wait_seconds can shorten the configured wait but not stretch it", async () => {
    // The configured wait is what fits under the client's tool timeout; 240 would overrun it.
    const stuck = () => [scripted([transcribing(40)])];
    expect((await scene(stuck(), { wait: 7 }).status(240)).waited).toBe(7);

    const { ctx, sleeps } = scene([], { wait: 7 });
    await toolHandlers.transcribe_video(ctx, {
      url: "https://www.bilibili.com/video/BV1zzzzzzzzz",
      wait_seconds: 240,
    });
    expect(sleeps).toHaveLength(7);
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
      facts: () => ({ workerAlive: true, ageSeconds: 0, pace: null }),
      waitSeconds: 240,
      horizonSeconds: 50,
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

describe("a server that is told to stop does not keep its callers", () => {
  test("a call holding on answers after one last reading, and says the server is restarting", async () => {
    const stop = new AbortController();
    const made = scene([scripted([transcribing(10)])]);
    made.ctx.stopping = stop.signal;
    // The stop comes while the call is in its third sleep.
    const clock = made.ctx.clock ?? systemClock;
    made.ctx.clock = {
      now: clock.now,
      async sleep(ms, signal) {
        await clock.sleep(ms, signal);
        if (made.sleeps.length === 3) stop.abort();
      },
    };
    const result = await made.status();
    expect(result).toMatchObject({ next: "wait", state: "transcribing", waited: 3 });
    expect(made.reads).toHaveLength(4);
    expect(result.lastLine).toContain("服务器正在重启");
    // Calling again now would find nobody there and cost DeepTutor its connection: not this turn.
    expect(result.lastLine).toContain(
      "下一步：这一轮不要再调用 Verbatim 的工具，告诉用户服务器正在更新，请他一分钟后再问；他回来后调用 get_video_status（video_id: `v1`）。",
    );
    expect(result.lastLine).not.toContain("现在就再调用");
    expect(result.lastLine).not.toContain("过几秒");

    // Without a stop the same call holds on to the end and says nothing of the kind.
    const calm = await scene([scripted([transcribing(10)])]).status();
    expect(calm.waited).toBe(25);
    expect(calm.lastLine).not.toContain("重启");
  });

  test("a transcript that is ready at that last reading is still handed over", async () => {
    const stop = new AbortController();
    stop.abort();
    const waiting = scene([scripted([transcribing(90)])]);
    waiting.ctx.stopping = stop.signal;
    expect(await waiting.status()).toMatchObject({ next: "wait", waited: 0 });

    const done = scene([scripted([{ state: "ready" }])]);
    done.ctx.stopping = stop.signal;
    const result = await done.status();
    expect(result).toMatchObject({ next: "read", waited: 0 });
    expect(result.lastLine).not.toContain("重启");
  });

  /**
   * A clock whose sleep only ever ends for the signal it was given, and time that never passes.
   * A wait that goes on sleeping after its signal has fired fails here instead of spinning.
   */
  function signalledClock() {
    let sleeps = 0;
    const clock: WaitClock = {
      now: () => 0,
      sleep: (_ms, signal) =>
        new Promise<void>((resolve, reject) => {
          sleeps += 1;
          if (sleeps > 20) reject(new Error("the wait went on after its signal"));
          else if (signal?.aborted) resolve();
          else signal?.addEventListener("abort", () => resolve(), { once: true });
        }),
    };
    const asleep = async () => {
      while (sleeps === 0) await Bun.sleep(0);
    };
    return { clock, asleep };
  }
  const within = <T>(waiting: Promise<T>) =>
    Promise.race([waiting, Bun.sleep(1_000).then(() => "still asleep" as const)]);

  test("the sleep itself ends for the stop and for the client, whichever comes", async () => {
    const waitWith = (stop: AbortSignal, client: AbortSignal, clock: WaitClock) =>
      awaitTranscript({
        read: async () => scripted([transcribing(40)]).detail,
        facts: () => ({ workerAlive: true, ageSeconds: 0, pace: null }),
        waitSeconds: 240,
        horizonSeconds: 50,
        signal: client,
        stop,
        clock,
      });
    const stopped = { stop: new AbortController(), client: new AbortController() };
    const first = signalledClock();
    const answered = waitWith(stopped.stop.signal, stopped.client.signal, first.clock);
    await first.asleep();
    stopped.stop.abort();
    expect(await within(answered)).toMatchObject({ next: "wait", serverStopping: true });

    // The client leaving still ends the call for good, with a server that might stop.
    const left = { stop: new AbortController(), client: new AbortController() };
    const second = signalledClock();
    const cancelled = waitWith(left.stop.signal, left.client.signal, second.clock);
    await second.asleep();
    left.client.abort();
    expect(await within(cancelled.catch((error: unknown) => error))).toBeInstanceOf(WaitAborted);
  });

  test("over HTTP: the signal given to the endpoint ends a call that is holding on, with an answer", async () => {
    const stop = new AbortController();
    const { clock, asleep } = signalledClock();
    const handle = mcpEndpoint({
      library: fakeLibrary([scripted([transcribing(40)])]),
      tokens: fakeTokens({ "alice-token": "alice" }),
      uploadLinks: noUploadLinks,
      pipeline: fakePipeline(),
      publicOrigin: "https://v.example.test",
      defaultWaitSeconds: 240,
      clock,
      stopping: stop.signal,
    });
    const answer = rpc(handle, "get_video_status", { video_id: "v1" });
    await asleep();
    stop.abort();
    const got = await within(answer);
    if (got === "still asleep") throw new Error("the call was still holding on");
    expect(got.json?.result.isError).toBeFalsy();
    expect(got.json?.result.structuredContent).toMatchObject({ next: "wait" });
    expect(got.json?.result.content[0]?.text).toContain("服务器正在重启");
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

describe("what the wait is decided from, read from the real database", () => {
  const T0 = 1_800_000_000_000;

  /** A server with alice and bob, and a way to give either a video with a transcribe job. */
  function world() {
    const server = testServer();
    for (const id of ["alice", "bob"]) {
      server.db
        .insert(user)
        .values({ id, name: id, email: `${id}@example.test` })
        .run();
    }
    let made = 0;
    const video = (owner: string, minutes: number | null, queuedAt: number) => {
      made += 1;
      const id = `video${made}`;
      const at = new Date(queuedAt);
      insertVideo(server.db, {
        id,
        userId: owner,
        platform: "web",
        title: id,
        durationMs: minutes === null ? null : minutes * MINUTE,
        createdAt: at,
        updatedAt: at,
      });
      const job = enqueueJob(
        server.db,
        { videoId: id, userId: owner, kind: "transcribe" },
        queuedAt,
      );
      return { id, job };
    };
    /** A video whose job ran from `at` for `seconds` and ended as `outcome` says. */
    const finished = (
      owner: string,
      minutes: number,
      at: number,
      seconds: number,
      outcome: "asr" | "platform_subtitles" | "failed" = "asr",
    ) => {
      const { id, job } = video(owner, minutes, at);
      const claimed = claimNextJob(server.db, "w", 90_000, at);
      if (claimed?.id !== job) throw new Error("the queue was not empty");
      const end = at + seconds * 1000;
      if (outcome === "failed") {
        finishJob(server.db, job, "w", { state: "failed", code: "asr_failed", detail: null }, end);
        // What an earlier, successful run left behind.
        saveTranscript(server.db, id, { ...text, origin: "asr" }, at - 1000);
      } else {
        finishJob(server.db, job, "w", { state: "succeeded" }, end);
        saveTranscript(server.db, id, { ...text, origin: outcome }, end);
      }
      return id;
    };
    return { server, video, finished };
  }
  const text = {
    engine: null,
    language: "zh",
    segments: [{ startMs: 0, endMs: 1000, text: "一句话" }],
  };

  test("finished runs are speech recognitions that succeeded, long enough, newest first, one person's or everyone's", () => {
    const { server, finished } = world();
    try {
      finished("alice", 30, T0, 60);
      finished("alice", 5, T0 + 1 * MINUTE, 10);
      finished("alice", 30, T0 + 2 * MINUTE, 2, "platform_subtitles");
      finished("alice", 30, T0 + 3 * MINUTE, 4, "failed");
      finished("bob", 60, T0 + 4 * MINUTE, 120);
      finished("alice", 40, T0 + 5 * MINUTE, 80);
      const pipeline = dbPipeline(server.db);
      const comparable = { minDurationMs: 20 * MINUTE, limit: 5 };
      expect(pipeline.recentRuns({ userId: "alice", ...comparable })).toEqual([
        ran(40, 80),
        ran(30, 60),
      ]);
      expect(pipeline.recentRuns({ userId: null, ...comparable })).toEqual([
        ran(40, 80),
        ran(60, 120),
        ran(30, 60),
      ]);
      expect(pipeline.recentRuns({ userId: null, minDurationMs: 0, limit: 2 })).toEqual([
        ran(40, 80),
        ran(60, 120),
      ]);
      expect(pipeline.recentRuns({ userId: "alice", minDurationMs: 0, limit: 5 })).toContainEqual(
        ran(5, 10),
      );
    } finally {
      server.cleanup();
    }
  });

  test("the job clock runs from when a worker took the job, starts over with it, and is its owner's", () => {
    const { server, video } = world();
    try {
      let now = T0 + 65_000;
      const pipeline = dbPipeline(server.db, () => now);
      const { id, job } = video("alice", null, T0);
      expect(pipeline.jobClock("alice", id)).toEqual({ queuedMs: 65_000, runningMs: null });

      claimNextJob(server.db, "w", 90_000, T0 + 5_000);
      expect(pipeline.jobClock("alice", id)).toEqual({ queuedMs: 65_000, runningMs: 60_000 });
      expect(pipeline.jobClock("bob", id)).toBeNull();

      // Handed back and taken again: back in the queue, then running from the second time.
      releaseJob(server.db, job, "w");
      expect(pipeline.jobClock("alice", id)).toEqual({ queuedMs: 65_000, runningMs: null });
      claimNextJob(server.db, "w", 90_000, T0 + 50_000);
      expect(pipeline.jobClock("alice", id)).toEqual({ queuedMs: 65_000, runningMs: 15_000 });

      now = T0 + 70_000;
      finishJob(server.db, job, "w", { state: "succeeded" }, now);
      expect(pipeline.jobClock("alice", id)).toBeNull();
    } finally {
      server.cleanup();
    }
  });

  test("time in the queue ends no wait; time running is what a running job is judged by", async () => {
    const { server, video } = world();
    try {
      // Queued three minutes ago, taken ten seconds ago.
      const now = T0 + 181_000;
      recordHeartbeat(server.db, "w", now);
      const { id } = video("alice", null, T0);
      const ctx: ToolContext = {
        library: server.library,
        uploadLinks: server.uploadLinks.owner,
        pipeline: dbPipeline(server.db, () => now),
        userId: "alice",
        publicOrigin: "https://v.example.test",
        // As configured on the server; each call here answers at once.
        defaultWaitSeconds: 25,
      };
      // Three minutes in the queue are no reason by themselves to stop waiting.
      const waiting = await toolHandlers.get_video_status(ctx, { video_id: id, wait_seconds: 0 });
      expect(waiting.structured).toMatchObject({ next: "wait", eta_seconds: null });

      claimNextJob(server.db, "w", 90_000, now - 10_000);
      const taken = await toolHandlers.get_video_status(ctx, { video_id: id, wait_seconds: 0 });
      expect(taken.structured).toMatchObject({ next: "wait", eta_seconds: null });
    } finally {
      server.cleanup();
    }
  });

  test("a worker is there for a minute after its last heartbeat, and not before its first", () => {
    const { server } = world();
    try {
      let now = T0;
      const pipeline = dbPipeline(server.db, () => now);
      expect(pipeline.workerAlive()).toBe(false);
      recordHeartbeat(server.db, "w", T0);
      now = T0 + 59_999;
      expect(pipeline.workerAlive()).toBe(true);
      now = T0 + 60_000;
      expect(pipeline.workerAlive()).toBe(false);
    } finally {
      server.cleanup();
    }
  });

  test("a video submitted to the real library: stalled without a worker, waited for with one, at the pace of the person's own runs", async () => {
    const { server, finished } = world();
    try {
      finished("alice", 30, Date.now() - 10 * MINUTE, 60);
      const ctx: ToolContext = {
        library: server.library,
        uploadLinks: server.uploadLinks.owner,
        pipeline: dbPipeline(server.db),
        userId: "alice",
        publicOrigin: "https://v.example.test",
        // As configured on the server; each call here answers at once.
        defaultWaitSeconds: 25,
      };
      const url = "https://www.bilibili.com/video/BV1ab411c7d9";
      const down = await toolHandlers.transcribe_video(ctx, { url, wait_seconds: 0 });
      expect(down.structured).toMatchObject({ next: "stalled", reused: false });
      const jobsThen = server.db.select().from(jobs).all().length;

      recordHeartbeat(server.db, "w");
      const up = await toolHandlers.transcribe_video(ctx, { url, wait_seconds: 0 });
      expect(up.structured).toMatchObject({ next: "wait", eta_seconds: null, reused: true });
      // Asking again did not queue it again.
      expect(server.db.select().from(jobs).all()).toHaveLength(jobsThen);

      // The worker takes it and learns it is two hours long: 4 minutes at 30 a second.
      const job = claimNextJob(server.db, "w", 90_000);
      server.db.$client.run("UPDATE videos SET duration_ms = ? WHERE id = ?", [
        120 * MINUTE,
        up.structured.video.video_id,
      ]);
      const running = await toolHandlers.get_video_status(ctx, {
        video_id: up.structured.video.video_id,
        wait_seconds: 0,
      });
      expect(running.structured).toMatchObject({
        next: "later",
        eta_seconds: 240,
        eta_basis: "history",
      });
      expect(job?.videoId).toBe(up.structured.video.video_id);
    } finally {
      server.cleanup();
    }
  });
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
      recordHeartbeat(server.db, "w");
      const handle = mcpEndpoint({
        library: server.library,
        tokens: fakeTokens({ "alice-token": "alice" }),
        uploadLinks: server.uploadLinks.owner,
        pipeline: dbPipeline(server.db),
        publicOrigin: "https://v.example.test",
        defaultWaitSeconds: 25,
      });
      const page = "https://www.douyin.com/video/7400000000000000001";
      const { json } = await rpc(handle, "transcribe_video", {
        url: `7.94 复制打开抖音，看看【作品】${page}，好看`,
        wait_seconds: 0,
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

describe("a link to a video's page on Verbatim itself", () => {
  test("is read by its id, with or without the moment it points at, and nothing is submitted", async () => {
    const { ctx, submitted } = scene([scripted([{ state: "ready" }])]);
    const plain = await toolHandlers.transcribe_video(ctx, {
      url: "https://v.example.test/videos/v1",
    });
    expect(plain.structured).toMatchObject({
      next: "read",
      reused: true,
      resubmitted: false,
      video: { video_id: "v1" },
    });
    expect(plain.text.split("\n")[0]).toBe("用户发来的是这个视频在 Verbatim 里的页面：**视频 v1**");
    expect(plain.text).not.toContain("链接指向");

    const at = await toolHandlers.transcribe_video(ctx, {
      url: "看看这一段 https://V.EXAMPLE.TEST/videos/v1/?t=754000 讲得好",
    });
    expect(at.structured).toMatchObject({ next: "read", video: { video_id: "v1" } });
    expect(at.text).toContain(
      "链接指向 [12:34](https://www.bilibili.com/video/BV1v1xxxxxxx?t=754)：问题多半和那一段有关，可用 get_transcript（video_id: `v1`，from_seconds=754）从那里读。",
    );
    expect(submitted).toEqual([]);
  });

  test("someone else's video, or one that is not there: the same one sentence, and no search that cannot find it", async () => {
    const handle = endpointOver(
      fakeLibrary([scripted([{ state: "ready" }], { owner: "bob", id: "b1" })]),
    );
    const others = await rpc(handle, "transcribe_video", {
      url: "https://v.example.test/videos/b1",
    });
    const missing = await rpc(handle, "transcribe_video", {
      url: "https://v.example.test/videos/zz",
    });
    expect(others.json?.result.isError).toBe(true);
    expect(others.json?.result.content).toEqual(missing.json?.result.content ?? []);
    expect(others.json?.result.content[0]?.text).toBe(
      "这个视频不在当前的视频库里（可能不是这个账号的，或已删除），请发原视频的链接。",
    );
  });

  test("the same path on another site is just another link", async () => {
    const { ctx, submitted } = scene([scripted([{ state: "ready" }])]);
    const said = await toolHandlers
      .transcribe_video(ctx, { url: "https://other.example.org/videos/v1" })
      .then(
        () => "answered",
        (error: Error) => error.message,
      );
    expect(submitted).toEqual(["https://other.example.org/videos/v1"]);
    expect(said).toContain("服务器抓不到这个链接");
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
  function submitting(submitMs: number, script: TranscriptState[], wait = 25) {
    const videos: FakeVideo[] = [];
    const made = scene(videos, { wait });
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

function endpointOver(
  library: Library,
  defaultWaitSeconds = 25,
  clock = fakeClock().clock,
  pipeline: Partial<Pipeline> = {},
) {
  return mcpEndpoint({
    library,
    tokens: fakeTokens({ "alice-token": "alice" }),
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline(pipeline),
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
      recordHeartbeat(server.db, "w");
      const handle = mcpEndpoint({
        library: server.library,
        tokens: fakeTokens({ "alice-token": "alice" }),
        uploadLinks: server.uploadLinks.owner,
        pipeline: dbPipeline(server.db),
        publicOrigin: "https://v.example.test",
        defaultWaitSeconds: 25,
      });
      const { events } = await rpc(
        handle,
        "transcribe_video",
        { url: "看看这个 https://www.bilibili.com/video/BV1ab411c7d9 讲得不错", wait_seconds: 0 },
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

  test("while the audio arrives, how much of it has is said in the words, the figure staying the transcription's", async () => {
    const script = [
      { state: "fetching" } as const,
      { state: "fetching", progress: 30 } as const,
      { state: "fetching", progress: 80 } as const,
      transcribing(5),
      { state: "ready" } as const,
    ];
    const handle = endpointOver(fakeLibrary([scripted(script)]));
    const { events } = await rpc(
      handle,
      "get_video_status",
      { video_id: "v1" },
      { progressToken: 9 },
    );
    expect(
      events.slice(0, -1).map((event) => [event.params?.message, event.params?.progress]),
    ).toEqual([
      ["正在获取音频", 1],
      ["正在获取音频（已下载 30%）", 1],
      ["正在获取音频（已下载 80%）", 1],
      ["转录中", 5],
      ["转录已完成", 100],
    ]);

    // And in the answer of a call that stops while it does.
    const still = scene([scripted([{ state: "fetching", progress: 45 }])]);
    expect((await still.status(0)).lastLine).toStartWith("还在处理：正在获取音频（已下载 45%）");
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
  const long = { durationMs: 120 * MINUTE };
  // Five minutes into a fetch that the default pace gives half a minute for the whole job.
  const stuck: Partial<Pipeline> = { jobClock: () => ({ queuedMs: 300_000, runningMs: 300_000 }) };
  const down: Partial<Pipeline> = { workerAlive: () => false };
  type Verdict = { next: string; eta_seconds: number | null; eta_basis: string | null };
  type Case = [string, TranscriptState[], object, Partial<Pipeline>, Verdict];
  const cases: Case[] = [
    [
      "read",
      [transcribing(90), { state: "ready" }],
      {},
      {},
      { next: "read", eta_seconds: 0, eta_basis: null },
    ],
    // No finished run to go by: 10 minutes at the default pace are 30 seconds.
    ["wait", [transcribing(0)], {}, {}, { next: "wait", eta_seconds: 30, eta_basis: "default" }],
    [
      "later with an estimate",
      [transcribing(0)],
      long,
      {},
      { next: "later", eta_seconds: 360, eta_basis: "default" },
    ],
    [
      "later for a late job",
      [{ state: "fetching" }],
      {},
      stuck,
      { next: "later", eta_seconds: 180, eta_basis: "recheck" },
    ],
    [
      "failed",
      [{ state: "fetching" }, failed],
      {},
      {},
      { next: "failed", eta_seconds: null, eta_basis: null },
    ],
    ["stalled", [queued], {}, down, { next: "stalled", eta_seconds: null, eta_basis: null }],
  ];
  const tools: McpToolName[] = ["get_video_status", "transcribe_video"];
  for (const [label, script, options, pipeline, expected] of cases) {
    for (const name of tools) {
      test(`${name} answers ${label} in the contract's shape`, async () => {
        const video = scripted(script, options);
        const handle = endpointOver(fakeLibrary([video]), 25, fakeClock().clock, pipeline);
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

test("over HTTP, what a job's progress promised is remembered from one call to the next", async () => {
  // Stuck at 95%, 100 seconds into a run history expected to take 30: each call alone would
  // promise a few seconds; only the server's memory sees the promise fail.
  const { clock } = fakeClock();
  const handle = endpointOver(fakeLibrary([scripted([transcribing(95)])]), 25, clock, {
    jobClock: () => ({ queuedMs: clock.now() + 100_000, runningMs: clock.now() + 100_000 }),
    recentRuns: () => [ran(10, 30)],
  });
  const answers: string[] = [];
  for (let calls = 0; calls < 8; calls++) {
    const { json } = await rpc(handle, "get_video_status", { video_id: "v1" });
    const next = String(json?.result.structuredContent?.next);
    answers.push(next);
    if (next !== "wait") break;
  }
  expect(answers).toEqual(["wait", "wait", "later"]);
});

test("over HTTP, the calls of one turn are counted from one request to the next", async () => {
  // Queued and never taken: no age makes it late; only the turn's six calls end the waiting.
  const { clock } = fakeClock();
  const handle = endpointOver(fakeLibrary([scripted([queued])]), 25, clock);
  const answers: string[] = [];
  for (let calls = 0; calls < 9; calls++) {
    const { json } = await rpc(handle, "get_video_status", { video_id: "v1" });
    const next = String(json?.result.structuredContent?.next);
    answers.push(next);
    if (next !== "wait") break;
  }
  expect(answers).toEqual(["wait", "wait", "wait", "wait", "wait", "later"]);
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
