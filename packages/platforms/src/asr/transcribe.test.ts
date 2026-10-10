import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  type Mock,
  spyOn,
  test,
} from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Credentials } from "@verbatim/core";
import { prepareAudio } from "../media/prepare";
import { transcribe } from "./transcribe";

const which = (name: string) =>
  Bun.which(name) ?? Bun.which(name, { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffmpeg = which("ffmpeg");
const ffprobe = which("ffprobe");
const tools = { ffmpeg: ffmpeg ?? "ffmpeg", ffprobe: ffprobe ?? "ffprobe" };
const KEY = "sk-test-key-for-fakes";

type Seen = { url: string; method: string; headers: Headers; body: unknown };

function fakeFetch(route: (seen: Seen) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    const request = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body,
    };
    seen.push(request);
    return route(request);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, seen };
}

// Recognition end to end against scripted providers, on real (generated) audio.
describe.skipIf(!ffmpeg || !ffprobe)("transcribe", () => {
  let dir = "";
  let audio = { path: "", durationMs: 0 };
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "vb-asr-"));
    const graph =
      "sine=f=440:d=2[a];anullsrc=r=44100:cl=mono:d=1[b];sine=f=660:d=2[c];[a][b][c]concat=n=3:v=0:a=1[out]";
    const made = Bun.spawnSync([
      tools.ffmpeg,
      ...["-v", "error", "-filter_complex", graph, "-map", "[out]", join(dir, "in.wav")],
    ]);
    expect(made.exitCode).toBe(0);
    const prepared = await prepareAudio(
      tools,
      join(dir, "in.wav"),
      dir,
      60_000,
      new AbortController().signal,
    );
    audio = { path: prepared.audioPath, durationMs: prepared.durationMs };
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const DS = "https://dashscope.aliyuncs.com";
  const OSS = "https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com";
  const TASK = `${DS}/api/v1/tasks/task-1`;
  const RESULT = "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/r/1.json?Signature=abc";
  const credentials: Credentials = {
    provider: "dashscope",
    baseUrl: null,
    model: "qwen-audio-3.0-asr-flash",
    apiKey: KEY,
  };
  const hello = { startMs: 100, endMs: 900, text: "你好。" };
  const bye = { startMs: 3_200, endMs: 4_800, text: "再见。" };
  const plain = [hello, bye];

  type Script = {
    statuses?: string[];
    /** While this says no, every status check answers RUNNING. */
    ready?: () => boolean;
    submit?: () => Response;
    resultUrl?: string;
    result?: () => Response;
    generation?: () => Response;
  };

  /** 百炼: chunk recognition with word times, and a diarization job beside it. */
  function bailian(script: Script = {}) {
    let checks = 0;
    return ({ url }: Seen): Response => {
      if (url.startsWith(`${DS}/api/v1/uploads?`)) {
        return Response.json({
          data: {
            policy: "p",
            signature: "s",
            upload_dir: "dashscope-instant/abc",
            upload_host: OSS,
            oss_access_key_id: "id",
            x_oss_object_acl: "private",
            x_oss_forbid_overwrite: "true",
          },
        });
      }
      if (url.startsWith(OSS)) return new Response("");
      if (url === `${DS}/api/v1/services/audio/asr/transcription`) {
        return script.submit?.() ?? Response.json({ output: { task_id: "task-1" } });
      }
      if (url === TASK) {
        const statuses = script.statuses ?? ["RUNNING", "SUCCEEDED"];
        const ready = script.ready?.() ?? true;
        const status = ready ? statuses[Math.min(checks++, statuses.length - 1)] : "RUNNING";
        const result = {
          transcription_url: script.resultUrl ?? RESULT,
          subtask_status: "SUCCEEDED",
        };
        return Response.json({
          output: {
            task_id: "task-1",
            task_status: status,
            ...(status === "FAILED" ? { code: "Bad.Audio", message: `${KEY} ${RESULT}` } : {}),
            results: [result],
          },
        });
      }
      if (url === (script.resultUrl ?? RESULT)) {
        // Provider speaker ids 4 and 2: renumbered by first appearance.
        const sentence = (begin: number, end: number, speaker: number) => ({
          begin_time: begin,
          end_time: end,
          text: "…",
          speaker_id: speaker,
        });
        return (
          script.result?.() ??
          Response.json({
            transcripts: [
              { channel_id: 0, sentences: [sentence(0, 2_000, 4), sentence(3_000, 5_000, 2)] },
            ],
          })
        );
      }
      if (url === `${DS}/api/v1/services/aigc/multimodal-generation/generation`) {
        return (
          script.generation?.() ??
          Response.json({
            output: {
              text: "你好。再见。",
              sentence: {
                words: [
                  { begin_time: 100, end_time: 900, text: "你好", punctuation: "。" },
                  { begin_time: 3_200, end_time: 4_800, text: "再见", punctuation: "。" },
                ],
              },
            },
          })
        );
      }
      return new Response("unexpected", { status: 404 });
    };
  }

  const run = (
    fetch: typeof globalThis.fetch,
    signal = new AbortController().signal,
    input = audio,
  ) => {
    const progress: number[] = [];
    const done = transcribe(
      {
        fetch,
        userAgent: "test",
        tools,
        concurrency: 4,
        diarizeTimeScale: 0.001,
        retryTimeScale: 0.001,
      },
      input,
      credentials,
      signal,
      (n) => progress.push(n),
    );
    return { done, progress };
  };

  const GENERATION = `${DS}/api/v1/services/aigc/multimodal-generation/generation`;
  const generations = (seen: Seen[]) => seen.filter((s) => s.url === GENERATION).length;
  const spoken = [
    { ...hello, speaker: 0 },
    { ...bye, speaker: 1 },
  ];

  test("百炼: the text does not wait for the speakers, which follow when their job is done", async () => {
    // As with real audio, the diarization job outlasts the chunks: here until it is let go.
    let release = false;
    const { fetch, seen } = fakeFetch(bailian({ ready: () => release }));
    const { done, progress } = run(fetch);
    const result = await done;
    expect(result.engine).toBe("dashscope/qwen-audio-3.0-asr-flash");
    expect(result.segments).toStrictEqual(plain);
    expect(progress.at(-1)).toBe(100);
    expect(seen.some((s) => s.url === RESULT)).toBe(false);
    release = true;
    expect(await result.speakers?.ready).toStrictEqual(spoken);
    const generation = seen.find((s) => s.url === GENERATION);
    expect(generation?.headers.get("x-dashscope-ossresourceresolve")).toBe("enable");
    expect(String(generation?.body)).toContain('"data":"oss://dashscope-instant/abc/');
    // The key goes to 百炼's API only: never to OSS, never to the result link.
    const uploads = seen.filter((s) => s.url.startsWith(OSS));
    expect(uploads).toHaveLength(2);
    for (const upload of uploads) expect(upload.headers.get("authorization")).toBeNull();
    expect(seen.find((s) => s.url === RESULT)?.headers.get("authorization")).toBeNull();
    const keyed = seen.filter((s) => s.headers.get("authorization") === `Bearer ${KEY}`);
    expect(new Set(keyed.map((s) => new URL(s.url).origin))).toEqual(new Set([DS]));
  });

  test("百炼: speakers that are in before the text is done come with it", async () => {
    const route = bailian();
    const { fetch, seen } = fakeFetch(async (request) => {
      if (request.url === GENERATION) {
        // The chunk is held back until the speakers' result has been read.
        while (!seen.some((s) => s.url === RESULT)) await Bun.sleep(1);
        await Bun.sleep(5);
      }
      return route(request);
    });
    const result = await run(fetch).done;
    expect(result.segments).toStrictEqual(spoken);
    expect(result.speakers).toBeUndefined();
  });

  test("one voice adds nothing: the speakers resolve to null", async () => {
    let release = false;
    const result = () =>
      Response.json({
        transcripts: [
          { sentences: [{ begin_time: 0, end_time: 5_000, text: "…", speaker_id: 0 }] },
        ],
      });
    const { fetch } = fakeFetch(bailian({ ready: () => release, result }));
    const text = await run(fetch).done;
    expect(text.segments).toStrictEqual(plain);
    release = true;
    expect(await text.speakers?.ready).toBeNull();
  });

  test.each([
    ["the job fails", { statuses: ["RUNNING", "FAILED"] }],
    ["submitting answers 5xx", { submit: () => new Response("busy", { status: 502 }) }],
    ["the result is not JSON", { result: () => new Response("<html>") }],
    ["the result link is not https", { resultUrl: "http://r.oss-cn-beijing.aliyuncs.com/r.json" }],
    ["the result link is on another host", { resultUrl: "https://files.example.com/r.json" }],
  ] as [string, Script][])(
    "diarization fails when %s: the transcript is kept, without speakers",
    async (_, script) => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const { fetch, seen } = fakeFetch(bailian(script));
        const result = await run(fetch).done;
        expect(result.segments).toStrictEqual(plain);
        // Whether it failed before the text was done or after: nothing to add, one log line.
        expect((await result.speakers?.ready) ?? null).toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
        const line = warn.mock.calls[0]?.map(String).join(" ") ?? "";
        for (const secret of [KEY, "aliyuncs.com", "example.com", "http"]) {
          expect(line).not.toContain(secret);
        }
        expect(seen.some((s) => s.url === script.resultUrl)).toBe(false);
      } finally {
        warn.mockRestore();
      }
    },
  );

  test("cancelling the speakers stops their job, quietly", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { fetch, seen } = fakeFetch(bailian({ statuses: ["RUNNING"] }));
      const result = await run(fetch).done;
      expect(result.speakers).toBeDefined();
      result.speakers?.cancel();
      expect(await result.speakers?.ready).toBeNull();
      const count = seen.length;
      await Bun.sleep(50);
      expect(seen.length).toBe(count);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("an abort after the text is done calls off the speakers too", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const controller = new AbortController();
      const { fetch, seen } = fakeFetch(bailian({ statuses: ["RUNNING"] }));
      const result = await run(fetch, controller.signal).done;
      controller.abort();
      expect(await result.speakers?.ready).toBeNull();
      const count = seen.length;
      await Bun.sleep(50);
      expect(seen.length).toBe(count);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("an abort while chunks are recognised fails the transcript and stops the diarization job", async () => {
    const controller = new AbortController();
    const route = bailian({ statuses: ["RUNNING"] });
    const { fetch, seen } = fakeFetch(async (request) => {
      if (request.url === GENERATION) {
        while (!seen.some((s) => s.url === TASK)) await Bun.sleep(1);
        controller.abort();
      }
      return route(request);
    });
    await expect(run(fetch, controller.signal).done).rejects.toMatchObject({ code: "canceled" });
    const count = seen.length;
    await Bun.sleep(50);
    expect(seen.length).toBe(count);
  });

  test("a failed chunk stops the diarization job", async () => {
    const generation = () => Response.json({ code: "InvalidParameter" }, { status: 400 });
    const { fetch, seen } = fakeFetch(bailian({ statuses: ["RUNNING"], generation }));
    const error = await run(fetch).done.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: "asr_failed" });
    const count = seen.length;
    await Bun.sleep(50);
    expect(seen.length).toBe(count);
  });

  describe("sound nobody speaks in", () => {
    const SILICONFLOW: Credentials = {
      provider: "siliconflow",
      baseUrl: null,
      model: "FunAudioLLM/SenseVoiceSmall",
      apiKey: KEY,
    };
    // 百炼's answer to audio it hears no voice in, and the same said with a 200.
    const refusal = () =>
      Response.json({ code: "CLIENT_ERROR", message: "no speech" }, { status: 400 });
    const wordless = () => Response.json({ output: { text: "", sentence: { words: [] } } });

    let twoChunks = { path: "", durationMs: 0 };
    let warn: Mock<typeof console.warn>;
    beforeAll(async () => {
      // 70 s of tone, a pause, 60 s of tone: two chunks for 百炼, the second one the shorter.
      const graph =
        "sine=f=440:d=70[a];anullsrc=r=44100:cl=mono:d=1[b];sine=f=660:d=60[c];" +
        "[a][b][c]concat=n=3:v=0:a=1[out]";
      const made = Bun.spawnSync([
        tools.ffmpeg,
        ...["-v", "error", "-filter_complex", graph, "-map", "[out]", join(dir, "two.wav")],
      ]);
      expect(made.exitCode).toBe(0);
      const work = join(dir, "two");
      await Bun.write(join(work, ".keep"), "");
      const prepared = await prepareAudio(
        tools,
        join(dir, "two.wav"),
        work,
        600_000,
        new AbortController().signal,
      );
      twoChunks = { path: prepared.audioPath, durationMs: prepared.durationMs };
    });
    beforeEach(() => {
      warn = spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => warn.mockRestore());

    /**
     * 百炼 answering each of the two chunks its own way (null: with the usual words), told apart
     * by what was uploaded for them: the second chunk is the smallest upload of the three (the
     * whole file goes up too, for the speakers).
     */
    function twoAnswers(first: (() => Response) | null, second: (() => Response) | null) {
      const route = bailian({ statuses: ["RUNNING"] });
      const sizes = new Map<string, number>();
      return fakeFetch(async (request) => {
        if (request.url.startsWith(OSS)) {
          const form = request.body as FormData;
          sizes.set(String(form.get("key")), (form.get("file") as File).size);
        }
        if (request.url === GENERATION) {
          while (sizes.size < 3) await Bun.sleep(1);
          const mine = sizes.get(/oss:\/\/([^"]+)/.exec(String(request.body))?.[1] ?? "");
          const answer = mine === Math.min(...sizes.values()) ? second : first;
          if (answer) return answer();
        }
        return route(request);
      });
    }

    test.each([
      ["refuses a chunk with 400 CLIENT_ERROR", refusal],
      ["answers a chunk without words", wordless],
    ])("百炼 %s: that chunk is empty, the rest is the transcript", async (_, answer) => {
      const { fetch, seen } = twoAnswers(null, answer);
      const result = await run(fetch, undefined, twoChunks).done;
      result.speakers?.cancel();
      expect(result.segments).toStrictEqual(plain);
      expect(generations(seen)).toBe(2);
      // One log line: how many chunks were empty, of how many.
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toMatch(/^百炼有 1 段没有识别出文字（共 2 段）/);
    });

    test("百炼 refuses one chunk and finds no words in the other: the refusal is the failure", async () => {
      const { fetch } = twoAnswers(refusal, wordless);
      await expect(run(fetch, undefined, twoChunks).done).rejects.toMatchObject({
        code: "asr_failed",
        detail: "百炼返回 HTTP 400（CLIENT_ERROR）",
      });
    });

    test("another kind of 400 fails the transcript even when other chunks have words", async () => {
      const invalid = () => Response.json({ code: "InvalidParameter" }, { status: 400 });
      const { fetch } = twoAnswers(null, invalid);
      await expect(run(fetch, undefined, twoChunks).done).rejects.toMatchObject({
        code: "asr_failed",
        detail: "百炼返回 HTTP 400（InvalidParameter）",
      });
    });

    test("百炼 finds no words in any chunk: no segments, and the speakers are called off", async () => {
      const { fetch, seen } = fakeFetch(bailian({ statuses: ["RUNNING"], generation: wordless }));
      const result = await run(fetch).done;
      expect(result.segments).toEqual([]);
      expect(result.speakers).toBeUndefined();
      const count = seen.length;
      await Bun.sleep(50);
      expect(seen.length).toBe(count);
    });

    test("OpenAI-compatible: empty text for every chunk is no segments too, not a failure", async () => {
      const { fetch, seen } = fakeFetch(() => Response.json({ text: "" }));
      const result = await transcribe(
        { fetch, userAgent: "test", tools, concurrency: 4 },
        twoChunks,
        SILICONFLOW,
        new AbortController().signal,
        () => {},
      );
      expect(result.segments).toEqual([]);
      expect(seen.length).toBeGreaterThan(1);
    });
  });

  describe("too many requests", () => {
    const throttled = () => Response.json({ code: "Throttling.RateQuota" }, { status: 429 });

    test("a chunk told to slow down is given time and tried again, not failed", async () => {
      // The audio is one chunk. It is refused through two whole rounds of quick retries (3
      // requests each, a long wait after each round), then served.
      let refusals = 6;
      const route = bailian();
      const { fetch, seen } = fakeFetch((request) =>
        request.url === GENERATION && refusals-- > 0 ? throttled() : route(request),
      );
      const result = await run(fetch).done;
      expect(result.segments.map((s) => s.text)).toEqual(["你好。", "再见。"]);
      expect(generations(seen)).toBe(7);
    });

    test.each([
      ["answers 503", () => new Response("busy", { status: 503 })],
      [
        "drops the connection",
        () => {
          throw new TypeError("socket closed");
        },
      ],
    ] as [string, () => Response][])(
      "a provider that %s for a while is waited for in the same way",
      async (_, failing) => {
        let failures = 6;
        const route = bailian();
        const { fetch, seen } = fakeFetch((request) =>
          request.url === GENERATION && failures-- > 0 ? failing() : route(request),
        );
        const result = await run(fetch).done;
        expect(result.segments.map((s) => s.text)).toEqual(["你好。", "再见。"]);
        expect(generations(seen)).toBe(7);
      },
    );

    test("patience runs out: after the waits the transcript fails as a provider failure", async () => {
      const { fetch, seen } = fakeFetch(bailian({ generation: throttled }));
      await expect(run(fetch).done).rejects.toMatchObject({ code: "asr_failed" });
      // The first round and one more after each of the three waits, 3 requests a round.
      expect(generations(seen)).toBe(12);
    });

    test("an empty balance is not a matter of pace: no waiting, no second request", async () => {
      const generation = () => Response.json({ code: "insufficient_quota" }, { status: 429 });
      const { fetch, seen } = fakeFetch(bailian({ generation }));
      await expect(run(fetch).done).rejects.toMatchObject({ code: "asr_quota_exceeded" });
      expect(generations(seen)).toBe(1);
    });
  });

  test("after 'too many requests' only half as many chunks run side by side", async () => {
    // 100 s of tone with a pause every 10 s: at most 20 s a chunk for this engine, so 5 or more.
    const graph =
      "sine=f=440:d=9.5[a];anullsrc=r=44100:cl=mono:d=0.5[b];[a][b]concat=n=2:v=0:a=1[out]";
    const made = Bun.spawnSync([
      tools.ffmpeg,
      ...["-v", "error", "-filter_complex", graph, "-map", "[out]", join(dir, "beat.wav")],
    ]);
    expect(made.exitCode).toBe(0);
    const list = join(dir, "beat.txt");
    await Bun.write(list, "file 'beat.wav'\n".repeat(10));
    const joined = Bun.spawnSync([
      tools.ffmpeg,
      ...["-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy"],
      join(dir, "long.wav"),
    ]);
    expect(joined.exitCode).toBe(0);
    const work = join(dir, "long");
    await Bun.write(join(work, ".keep"), "");
    const prepared = await prepareAudio(
      tools,
      join(dir, "long.wav"),
      work,
      600_000,
      new AbortController().signal,
    );

    // The first four chunks go out together and each is refused through its quick retries
    // (12 requests). From then on only requests after those are watched.
    const REFUSED = 12;
    let requests = 0;
    let firstWave = 0;
    let late = 0;
    let peakBefore = 0;
    let peakAfter = 0;
    const { fetch } = fakeFetch(async () => {
      const mine = ++requests;
      if (mine <= 4) {
        firstWave++;
        peakBefore = Math.max(peakBefore, firstWave);
        // Held until all four are in, so that they are seen side by side whatever ffmpeg's pace.
        for (let waited = 0; firstWave < 4 && waited < 2_000; waited++) await Bun.sleep(1);
      }
      if (mine <= REFUSED) {
        return Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 });
      }
      late++;
      peakAfter = Math.max(peakAfter, late);
      await Bun.sleep(5);
      late--;
      return Response.json({ text: "好。" });
    });
    const result = await transcribe(
      { fetch, userAgent: "test", tools, concurrency: 4, retryTimeScale: 0.001 },
      { path: prepared.audioPath, durationMs: prepared.durationMs },
      { provider: "siliconflow", baseUrl: null, model: "FunAudioLLM/SenseVoiceSmall", apiKey: KEY },
      new AbortController().signal,
      () => {},
    );
    expect(result.segments.length).toBeGreaterThanOrEqual(5);
    expect(peakBefore).toBe(4);
    // Four refusals halve four lanes down to one: the rest goes out one request at a time.
    expect(peakAfter).toBe(1);
  });

  test("OpenAI-compatible: WAV upload, text shared out over the chunk", async () => {
    const { fetch, seen } = fakeFetch(() => Response.json({ text: "你好呀。再见了。" }));
    const result = await transcribe(
      { fetch, userAgent: "test", tools, concurrency: 4 },
      audio,
      { provider: "siliconflow", baseUrl: null, model: "FunAudioLLM/SenseVoiceSmall", apiKey: KEY },
      new AbortController().signal,
      () => {},
    );
    expect(seen.map((s) => s.url)).toEqual(["https://api.siliconflow.cn/v1/audio/transcriptions"]);
    const form = seen[0]?.body as FormData;
    expect(form.get("model")).toBe("FunAudioLLM/SenseVoiceSmall");
    const file = form.get("file") as File;
    expect(new TextDecoder().decode((await file.bytes()).slice(0, 4))).toBe("RIFF");
    const [first, second] = result.segments;
    expect(first?.text).toBe("你好呀。");
    expect(second?.text).toBe("再见了。");
    expect(first?.startMs).toBe(0);
    expect(second?.endMs).toBe(audio.durationMs);
    expect(first?.endMs).toBe(second?.startMs as number);
  });

  test("a recording quieter than a pause is sent whole, not taken for silence", async () => {
    // The same audio 20 dB down: its loudest moment is under the level of an ordinary pause.
    const made = Bun.spawnSync([
      tools.ffmpeg,
      ...["-v", "error", "-y", "-i", join(dir, "in.wav"), "-af", "volume=-20dB"],
      join(dir, "hushed.wav"),
    ]);
    expect(made.exitCode).toBe(0);
    const work = join(dir, "hushed");
    await Bun.write(join(work, ".keep"), "");
    const hushed = await prepareAudio(
      tools,
      join(dir, "hushed.wav"),
      work,
      60_000,
      new AbortController().signal,
    );
    const { fetch, seen } = fakeFetch(() => Response.json({ text: "你好呀。" }));
    const result = await transcribe(
      { fetch, userAgent: "test", tools, concurrency: 4 },
      { path: hushed.audioPath, durationMs: hushed.durationMs },
      { provider: "siliconflow", baseUrl: null, model: "FunAudioLLM/SenseVoiceSmall", apiKey: KEY },
      new AbortController().signal,
      () => {},
    );
    expect(seen).toHaveLength(1);
    expect(result.segments).toEqual([{ startMs: 0, endMs: hushed.durationMs, text: "你好呀。" }]);
  });

  test("an unsafe typed address fails before any audio is sent", async () => {
    const { fetch, seen } = fakeFetch(() => Response.json({ text: "x" }));
    const run = transcribe(
      { fetch, userAgent: "test", tools, concurrency: 4 },
      audio,
      {
        provider: "openai_compatible",
        baseUrl: "http://192.168.1.2:8000/v1",
        model: "whisper-1",
        apiKey: KEY,
      },
      new AbortController().signal,
      () => {},
    );
    await expect(run).rejects.toMatchObject({ code: "asr_failed" });
    expect(seen).toEqual([]);
  });
});
