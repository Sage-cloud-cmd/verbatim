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
import type { SegmentInput } from "@verbatim/contract";
import {
  type AudioSpan,
  type Credentials,
  type Unfinished,
  UnfinishedRecognition,
} from "@verbatim/core";
import { createPlatforms } from "../index";
import { type PlannedChunk, planChunks } from "../media/chunks";
import { prepareAudio } from "../media/prepare";
import { detectSilences } from "../media/tools";
import { OPENAI_MAX_CHUNK_MS } from "./openai";
import { sentencesFromWords, type Word } from "./sentences";
import { settledSentences, slowPiece, transcribe } from "./transcribe";

const which = (name: string) =>
  Bun.which(name) ?? Bun.which(name, { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffmpeg = which("ffmpeg");
const ffprobe = which("ffprobe");
const tools = { ffmpeg: ffmpeg ?? "ffmpeg", ffprobe: ffprobe ?? "ffprobe" };
const KEY = "sk-test-key-for-fakes";
/** 百炼 chunks of two minutes here, so each tone of a minute or more is one chunk. */
const CHUNK_MS = 120_000;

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

// What is shown while later chunks are still out must never have to be taken back.
test("the settled sentences of a longer stretch begin with those of every shorter one, and the final cut with them all", () => {
  // A small deterministic generator: the same words on every run.
  let seed = 20261010;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)] as T;
  let grew = 0;
  for (let round = 0; round < 300; round++) {
    // Words as chunks deliver them: times never go backwards, some words have no length (clamped
    // to their chunk's end), punctuation comes and goes, and a lone "." may be an abbreviation.
    const words: Word[] = [];
    let at = 0;
    const count = 5 + Math.floor(random() * 60);
    for (let i = 0; i < count; i++) {
      const startMs = at + pick([0, 0, 40, 300]);
      const endMs = startMs + pick([0, 0, 200, 450]);
      words.push({
        startMs,
        endMs,
        text: pick(["学习", "今天", "the", "v2", "io", "A", " ", ""]),
        punctuation: pick(["", "", "", "", "，", "。", ".", "？"]),
      });
      at = endMs;
    }
    // Where the chunks end: a few places anywhere in the words, mid-sentence included.
    const ends = [...new Set(Array.from({ length: 4 }, () => Math.floor(random() * count)))]
      .filter((end) => end > 0)
      .sort((a, b) => a - b);
    const final = sentencesFromWords(words);
    let shown: SegmentInput[] = [];
    for (const end of ends) {
      const settled = settledSentences(words.slice(0, end));
      expect(settled.slice(0, shown.length)).toStrictEqual(shown);
      expect(final.slice(0, settled.length)).toStrictEqual(settled);
      if (settled.length > shown.length) grew++;
      shown = settled;
    }
  }
  // Not vacuous: in most rounds there was text to show before the end, and it grew.
  expect(grew).toBeGreaterThan(300);
});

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
    model: "qwen-audio-3.1-asr-flash",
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
    input: { path: string; durationMs: number; speakers?: boolean } = audio,
  ) => {
    const progress: number[] = [];
    const done = transcribe(
      {
        fetch,
        userAgent: "test",
        dashscopeChunkMs: CHUNK_MS,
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
  /** How many bytes of MP3 a recognition request carries inline, or null for an `oss://` one. */
  const inlineBytes = (body: unknown): number | null => {
    const found = /"data":"data:audio\/mpeg;base64,([^"]*)"/.exec(String(body));
    return found ? Buffer.from(found[1] ?? "", "base64").length : null;
  };
  const generations = (seen: Seen[]) => seen.filter((s) => s.url === GENERATION).length;
  const spoken = [
    { ...hello, speaker: 0 },
    { ...bye, speaker: 1 },
  ];

  /** Tone for each length in turn with a pause after it, normalised: a chunk per tone. */
  async function tones(name: string, seconds: number[], pause: number) {
    const inputs = seconds.flatMap((d, i) => [
      `sine=f=${440 + i * 110}:d=${d}[t${i}]`,
      `anullsrc=r=44100:cl=mono:d=${pause}[p${i}]`,
    ]);
    const order = seconds.map((_, i) => `[t${i}][p${i}]`).join("");
    const graph = `${inputs.join(";")};${order}concat=n=${seconds.length * 2}:v=0:a=1[out]`;
    const wav = join(dir, `${name}.wav`);
    const made = Bun.spawnSync([
      tools.ffmpeg,
      ...["-v", "error", "-filter_complex", graph, "-map", "[out]", wav],
    ]);
    expect(made.exitCode).toBe(0);
    const work = join(dir, name);
    await Bun.write(join(work, ".keep"), "");
    const prepared = await prepareAudio(tools, wav, work, 900_000, new AbortController().signal);
    return { path: prepared.audioPath, durationMs: prepared.durationMs };
  }

  /** One held door per chunk: a test opens them in the order chunks are to come back. */
  function doors(count: number) {
    const each = Array.from({ length: count }, () => Promise.withResolvers<void>());
    return { wait: (i: number) => each[i]?.promise, open: (i: number) => each[i]?.resolve() };
  }

  /**
   * Which chunk the upload named `key` belongs to, once `count` uploads are in: each chunk is
   * longer than the one before, so they are told apart by how much was sent for them.
   */
  async function chunkOf(sizes: Map<string, number>, key: string, count: number) {
    while (sizes.size < count) await Bun.sleep(1);
    const sorted = [...sizes.values()].sort((a, b) => a - b);
    expect(new Set(sorted).size).toBe(count);
    return sorted.indexOf(sizes.get(key) ?? -1);
  }

  async function until(done: () => boolean) {
    for (let waited = 0; !done(); waited++) {
      if (waited > 5_000) throw new Error("timed out");
      await Bun.sleep(1);
    }
  }

  const word = (begin: number, end: number, text: string, punctuation = "") => ({
    begin_time: begin,
    end_time: end,
    text,
    punctuation,
  });

  test("百炼: the text does not wait for the speakers, which follow when their job is done", async () => {
    // As with real audio, the diarization job outlasts the chunks: here until it is let go.
    let release = false;
    const { fetch, seen } = fakeFetch(bailian({ ready: () => release }));
    const { done, progress } = run(fetch);
    const result = await done;
    expect(result.engine).toBe("dashscope/qwen-audio-3.1-asr-flash");
    expect(result.segments).toStrictEqual(plain);
    expect(progress.at(-1)).toBe(100);
    expect(seen.some((s) => s.url === RESULT)).toBe(false);
    release = true;
    expect(await result.speakers?.ready).toStrictEqual(spoken);
    // The chunk goes inline, in the request itself; only the whole file is uploaded, for the
    // speakers.
    const generation = seen.find((s) => s.url === GENERATION);
    expect(generation?.headers.get("x-dashscope-ossresourceresolve")).toBeNull();
    expect(inlineBytes(generation?.body)).toBeGreaterThan(0);
    // The key goes to 百炼's API only: never to OSS, never to the result link.
    const uploads = seen.filter((s) => s.url.startsWith(OSS));
    expect(uploads).toHaveLength(1);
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
    expect(result.speakersMissing).toBeUndefined();
  });

  test("百炼 told to expect one voice: no diarization job, no speakers", async () => {
    const { fetch, seen } = fakeFetch(bailian());
    const result = await run(fetch, undefined, { ...audio, speakers: false }).done;
    expect(result.segments).toStrictEqual(plain);
    expect(result.speakers).toBeUndefined();
    // Nobody asked: nothing is missing.
    expect(result.speakersMissing).toBeUndefined();
    expect(seen.some((s) => s.url === `${DS}/api/v1/services/audio/asr/transcription`)).toBe(false);
  });

  test("百炼 asked to tell voices apart in audio longer than its pass takes: no pass, and the transcript says why", async () => {
    // Two seconds of tone and silence, taken for audio of just over two hours: what the pass
    // goes by is the length it is told.
    const graph = "sine=f=440:d=2[a];anullsrc=r=44100:cl=mono:d=2[b];[a][b]concat=n=2:v=0:a=1[out]";
    const made = Bun.spawnSync([
      tools.ffmpeg,
      ...["-v", "error", "-filter_complex", graph, "-map", "[out]", join(dir, "long-ish.wav")],
    ]);
    expect(made.exitCode).toBe(0);
    const work = join(dir, "long-ish");
    await Bun.write(join(work, ".keep"), "");
    const prepared = await prepareAudio(
      tools,
      join(dir, "long-ish.wav"),
      work,
      60_000,
      new AbortController().signal,
    );
    const generation = () =>
      Response.json({
        output: {
          text: "你好。",
          sentence: {
            words: [{ begin_time: 100, end_time: 900, text: "你好", punctuation: "。" }],
          },
        },
      });
    const { fetch, seen } = fakeFetch(bailian({ generation }));
    const longer = { path: prepared.audioPath, durationMs: 2 * 3_600_000 + 1_000 };
    const result = await run(fetch, undefined, longer).done;
    expect(result.segments[0]).toStrictEqual(hello);
    expect(result.speakersMissing).toBe("音频超过 2 小时，说话人分离只做 2 小时以内的音频");
    expect(result.speakers).toBeUndefined();
    expect(seen.some((s) => s.url === `${DS}/api/v1/services/audio/asr/transcription`)).toBe(false);
  });

  test("a recognizer without a pass asked to tell voices apart says it cannot", async () => {
    const { fetch } = fakeFetch(() => Response.json({ text: "你好呀。" }));
    const siliconflow: Credentials = {
      provider: "siliconflow",
      baseUrl: null,
      model: "FunAudioLLM/SenseVoiceSmall",
      apiKey: KEY,
    };
    const asked = await transcribe(
      { fetch, userAgent: "test", dashscopeChunkMs: CHUNK_MS, tools, concurrency: 4 },
      { ...audio, speakers: true },
      siliconflow,
      new AbortController().signal,
      () => {},
    );
    expect(asked.speakersMissing).toBe("这个语音识别服务不能区分说话人");
    // Left to its default, it is not asked: nothing to say.
    const quiet = await transcribe(
      { fetch, userAgent: "test", dashscopeChunkMs: CHUNK_MS, tools, concurrency: 4 },
      audio,
      siliconflow,
      new AbortController().signal,
      () => {},
    );
    expect(quiet.speakersMissing).toBeUndefined();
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
    expect(text.speakers?.missing?.()).toBe("只听出一个人的声音");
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
        // Whether it failed before the text was done or after: nothing to add, one log line,
        // and why in plain words.
        expect((await result.speakers?.ready) ?? null).toBeNull();
        const missing = result.speakers ? result.speakers.missing?.() : result.speakersMissing;
        expect(missing).toStartWith("说话人分离没有完成：百炼");
        expect(warn).toHaveBeenCalledTimes(1);
        const line = warn.mock.calls[0]?.map(String).join(" ") ?? "";
        for (const secret of [KEY, "aliyuncs.com", "example.com", "http"]) {
          expect(line).not.toContain(secret);
          expect(missing).not.toContain(secret);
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
      // Called off is not a reason.
      expect(result.speakers?.missing?.()).toBeNull();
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

  describe("a chunk that fails", () => {
    const SILICONFLOW = "https://api.siliconflow.cn/v1/audio/transcriptions";
    const SUBMIT = `${DS}/api/v1/services/audio/asr/transcription`;
    const backup: Credentials = {
      provider: "siliconflow",
      baseUrl: null,
      model: "FunAudioLLM/SenseVoiceSmall",
      apiKey: "sk-backup-key-for-fakes",
    };
    const BOTH = "dashscope/qwen-audio-3.1-asr-flash + siliconflow/FunAudioLLM/SenseVoiceSmall";
    type Audio = { path: string; durationMs: number; plan: PlannedChunk[] };
    /** Tones of the given lengths with a pause after each, and where 百炼's chunks of it are. */
    async function planned(name: string, seconds: number[]): Promise<Audio> {
      const audio = await tones(name, seconds, 1);
      const signal = new AbortController().signal;
      const silences = await detectSilences(tools, audio.path, audio.durationMs, signal);
      return { ...audio, plan: planChunks(audio.durationMs, silences, CHUNK_MS) };
    }
    let four: Audio = { path: "", durationMs: 0, plan: [] };
    let six: Audio = { path: "", durationMs: 0, plan: [] };
    beforeAll(async () => {
      // A chunk per tone in both.
      four = await planned("fail-four", [70, 80, 90, 100]);
      six = await planned("fail-six", [61, 62, 63, 64, 65, 66]);
      expect(four.plan).toHaveLength(4);
      expect(six.plan).toHaveLength(6);
    });
    let lines: string[] = [];
    beforeEach(() => {
      lines = [];
    });
    const span = (audio: Audio, from: number, to = from): AudioSpan => ({
      startMs: audio.plan[from]?.startMs ?? -1,
      endMs: audio.plan[to]?.endMs ?? -1,
    });
    const invalid = () => Response.json({ code: "InvalidParameter" }, { status: 400 });
    const arrears = () => Response.json({ code: "Arrearage" }, { status: 400 });

    /**
     * 百炼 and 硅基流动 side by side. 百炼 tells the chunks of `audio` apart by how much was
     * uploaded for them (the whole file goes up for the speakers) and answers chunk `i` with
     * `answers[i]` when there is one, else with its one sentence 甲i。; `asked` lists the chunks
     * it recognised, in order. 硅基流动 answers every piece with 备用。; `sent` is how many
     * seconds of audio each piece was.
     */
    function providers(
      audio: Audio,
      answers: Record<number, () => Response | Promise<Response>> = {},
      script: Script = { statuses: ["RUNNING"] },
      backupText: string | (() => Response) = "备用。",
    ) {
      const route = bailian(script);
      const uploaded = new Map<string, number | "whole">();
      const asked: number[] = [];
      const sent: number[] = [];
      const chunkOf = (bytes: number) => {
        // 64 kbps: 8 bytes a millisecond.
        const off = (chunk: PlannedChunk) => Math.abs(bytes - (chunk.endMs - chunk.startMs) * 8);
        if (bytes > 130_000 * 8) return "whole" as const;
        return audio.plan.reduce(
          (best, chunk, i) => (off(chunk) < off(audio.plan[best] as PlannedChunk) ? i : best),
          0,
        );
      };
      const { fetch, seen } = fakeFetch(async (request) => {
        if (request.url === SILICONFLOW) {
          const file = (request.body as FormData).get("file") as File;
          // 16 kHz mono 16-bit WAV: 32 bytes a millisecond after its header.
          sent.push((file.size - 44) / 32_000);
          return typeof backupText === "string"
            ? Response.json({ text: backupText })
            : backupText();
        }
        if (request.url.startsWith(OSS)) {
          const form = request.body as FormData;
          uploaded.set(String(form.get("key")), chunkOf((form.get("file") as File).size));
        }
        if (request.url === GENERATION) {
          const bytes = inlineBytes(request.body);
          const index =
            bytes === null
              ? uploaded.get(/oss:\/\/([^"]+)/.exec(String(request.body))?.[1] ?? "")
              : chunkOf(bytes);
          if (typeof index === "number") {
            asked.push(index);
            const answer = answers[index];
            if (answer) return answer();
            const words = [word(0, 1_000, `甲${index}`, "。")];
            return Response.json({ output: { text: "…", sentence: { words } } });
          }
        }
        return route(request);
      });
      return { fetch, seen, asked, sent };
    }

    const recognise = (
      fetch: typeof globalThis.fetch,
      audio: Audio,
      who: Credentials,
      options: {
        unfinished?: Unfinished;
        speakers?: boolean;
        lanes?: number;
        handOver?: boolean;
      } = {},
    ) => {
      const progress: number[] = [];
      const partials: SegmentInput[][] = [];
      const done = transcribe(
        {
          fetch,
          userAgent: "test",
          dashscopeChunkMs: CHUNK_MS,
          tools,
          concurrency: options.lanes ?? 4,
          diarizeTimeScale: 0.001,
          retryTimeScale: 0.001,
        },
        { path: audio.path, durationMs: audio.durationMs, speakers: options.speakers ?? false },
        who,
        new AbortController().signal,
        (n) => progress.push(n),
        (sentences) => partials.push([...sentences]),
        {
          log: (line) => lines.push(line),
          handOver: options.handOver ?? false,
          ...(options.unfinished ? { unfinished: options.unfinished } : {}),
        },
      );
      return { done, progress, partials };
    };

    async function stoppedShort(done: Promise<unknown>): Promise<UnfinishedRecognition> {
      const error = await done.then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(UnfinishedRecognition);
      return error as UnfinishedRecognition;
    }

    const texts = (segments: readonly SegmentInput[]) => segments.map((s) => s.text);
    const total = (seconds: readonly number[]) => seconds.reduce((sum, n) => sum + n, 0);
    const inOrder = (segments: readonly SegmentInput[]) =>
      segments.every((s, i) => i === 0 || s.startMs >= (segments[i - 1]?.startMs ?? 0));

    test("only that chunk is left: the others are recognised once each and kept, and the next recognizer gets that chunk alone, cut to its measure", async () => {
      const { fetch, seen, asked, sent } = providers(four, { 2: invalid });
      const stop = await stoppedShort(recognise(fetch, four, credentials).done);
      expect(stop).toMatchObject({
        code: "asr_failed",
        detail: "百炼返回 HTTP 400（InvalidParameter）",
      });
      expect(stop.unfinished.left).toEqual([span(four, 2)]);
      // The refused chunk was sent inline, then once more through an upload.
      expect(asked.toSorted()).toEqual([0, 1, 2, 2, 3]);

      const before = generations(seen);
      const result = await recognise(fetch, four, backup, { unfinished: stop.unfinished }).done;
      // 百炼 is asked nothing more; 硅基流动 only for that chunk's stretch, at most 20 s a piece.
      expect(generations(seen)).toBe(before);
      expect(sent.length).toBeGreaterThan(1);
      expect(Math.max(...sent)).toBeLessThanOrEqual(20.01);
      const left = span(four, 2);
      expect(total(sent)).toBeCloseTo((left.endMs - left.startMs) / 1000, 0);
      // Everything in time order, each part where it was said.
      expect(texts(result.segments)).toEqual([
        "甲0。",
        "甲1。",
        ...sent.map(() => "备用。"),
        "甲3。",
      ]);
      expect(inOrder(result.segments)).toBe(true);
      for (const s of result.segments.filter((s) => s.text === "备用。")) {
        expect(s.startMs).toBeGreaterThanOrEqual(left.startMs);
        expect(s.endMs).toBeLessThanOrEqual(left.endMs);
      }
      expect(result.engine).toBe(BOTH);
      expect(result.tookOver).toEqual({ spans: [left], all: false });
      expect(result.gaps).toBeUndefined();
    });

    test("two accounts of the same service: a takeover of part of the audio still names both, one of all of it the one", async () => {
      const other: Credentials = { ...credentials, apiKey: "sk-second-account-for-fakes" };
      /** 百炼 as `providers` has it, but for the second account every chunk has its words. */
      const accounts = (answers: Record<number, () => Response>) => {
        const base = providers(four, answers);
        const fetch = (async (input: string | URL, init?: RequestInit) => {
          const key = new Headers(init?.headers).get("authorization");
          if (String(input) === GENERATION && key === `Bearer ${other.apiKey}`) {
            const words = [word(0, 1_000, "乙", "。")];
            return Response.json({ output: { text: "…", sentence: { words } } });
          }
          return base.fetch(input, init);
        }) as unknown as typeof globalThis.fetch;
        return fetch;
      };
      const SAME = "dashscope/qwen-audio-3.1-asr-flash";

      const partly = accounts({ 2: invalid });
      const stop = await stoppedShort(recognise(partly, four, credentials).done);
      const some = await recognise(partly, four, other, { unfinished: stop.unfinished }).done;
      expect(some.engine).toBe(`${SAME} + ${SAME}`);
      expect(some.tookOver).toEqual({ spans: [span(four, 2)], all: false });

      const wholly = accounts({ 0: arrears });
      const refused = await stoppedShort(recognise(wholly, four, credentials, { lanes: 1 }).done);
      const all = await recognise(wholly, four, other, { unfinished: refused.unfinished }).done;
      expect(all.engine).toBe(SAME);
      expect(all.tookOver?.all).toBe(true);
    });

    test("a recognizer refused for its account is given no more chunks, keeps what came back, and leaves the rest to the next", async () => {
      const { fetch, asked, sent } = providers(four, { 1: arrears });
      const stop = await stoppedShort(recognise(fetch, four, credentials, { lanes: 1 }).done);
      expect(stop.code).toBe("asr_quota_exceeded");
      // The third and fourth chunks were never sent: each would have been refused too.
      expect(asked).toEqual([0, 1]);
      expect(stop.unfinished.left).toEqual([span(four, 1, 3)]);
      const result = await recognise(fetch, four, backup, { unfinished: stop.unfinished }).done;
      expect(texts(result.segments)).toEqual(["甲0。", ...sent.map(() => "备用。")]);
      expect(result.tookOver).toEqual({ spans: [span(four, 1, 3)], all: false });
      expect(result.engine).toBe(BOTH);
    });

    test("with no recognizer left, a refused account is the failure, however little is missing", async () => {
      const { fetch } = providers(six, { 5: arrears });
      const stop = await stoppedShort(recognise(fetch, six, credentials).done);
      expect(stop.unfinished.left).toEqual([span(six, 5)]);
      expect(() => stop.unfinished.settle()).toThrow(
        expect.objectContaining({ code: "asr_quota_exceeded" }),
      );
    });

    test("quick failures side by side, before anything has come back, do not stop the recognizer", async () => {
      // Side by side: the first and third fail at once, the second and fourth take their time.
      const slow = async () => {
        await Bun.sleep(40);
        return Response.json({
          output: { text: "…", sentence: { words: [word(0, 1_000, "慢", "。")] } },
        });
      };
      const { fetch, asked } = providers(six, { 0: invalid, 1: slow, 2: invalid, 3: slow });
      const stop = await stoppedShort(recognise(fetch, six, credentials, { lanes: 4 }).done);
      // Each refused chunk was sent inline, then once more through an upload.
      expect(asked.toSorted()).toEqual([0, 0, 1, 2, 2, 3, 4, 5]);
      expect(stop.unfinished.left).toEqual([span(six, 0), span(six, 2)]);
    });

    test("what 百炼 said each chunk cost adds up to one log line; a refused chunk is not counted", async () => {
      const costing = (input: number, output: number) => () =>
        Response.json({
          output: { text: "…", sentence: { words: [word(0, 1_000, "甲", "。")] } },
          usage: { input_tokens: input, output_tokens: output, total_tokens: input + output },
        });
      const { fetch } = providers(four, {
        0: costing(900, 40),
        1: costing(1_000, 50),
        2: () =>
          Response.json({
            output: { text: "…", sentence: { words: [word(0, 1_000, "乙", "。")] } },
          }),
        3: costing(1_300, 60),
      });
      await recognise(fetch, four, credentials).done;
      expect(lines.filter((line) => line.includes("用量"))).toEqual([
        "百炼用量：4 次请求，输入 3,200 Token，输出 150 Token，其中 1 次没报用量",
      ]);
    });

    describe("a provider that is down", () => {
      let twenty: Audio = { path: "", durationMs: 0, plan: [] };
      beforeAll(async () => {
        // Twenty tones of 10 to 15.7 s: a chunk each for 硅基流动, told apart by their length.
        const seconds = Array.from({ length: 20 }, (_, i) => Math.round((10 + i * 0.3) * 10) / 10);
        const audio = await tones("twenty", seconds, 0.5);
        const signal = new AbortController().signal;
        const silences = await detectSilences(tools, audio.path, audio.durationMs, signal);
        twenty = { ...audio, plan: planChunks(audio.durationMs, silences, OPENAI_MAX_CHUNK_MS) };
        expect(twenty.plan).toHaveLength(20);
      });
      const siliconflow: Credentials = {
        provider: "siliconflow",
        baseUrl: null,
        model: "FunAudioLLM/SenseVoiceSmall",
        apiKey: KEY,
      };
      /**
       * 硅基流动 answering `failing` (503 unless told otherwise) for the chunks in `down` (every one,
       * with `all`), and words otherwise, after `slowMs`.
       */
      function siliconflowFor(
        down: Set<number> | "all",
        {
          slowMs = 0,
          failing = () => new Response("busy", { status: 503 }),
          // Every request fails once this many chunks have come back: an outage starting late.
          outageAfter = Number.POSITIVE_INFINITY,
        } = {},
      ) {
        const asked = new Set<number>();
        const answered = new Set<number>();
        const { fetch } = fakeFetch(async (request) => {
          const file = (request.body as FormData).get("file") as File;
          const ms = (file.size - 44) / 32;
          const index = twenty.plan.reduce(
            (best, chunk, i) =>
              Math.abs(ms - (chunk.endMs - chunk.startMs)) <
              Math.abs(ms - ((twenty.plan[best]?.endMs ?? 0) - (twenty.plan[best]?.startMs ?? 0)))
                ? i
                : best,
            0,
          );
          asked.add(index);
          if (down === "all" || down.has(index) || answered.size >= outageAfter) return failing();
          await Bun.sleep(slowMs);
          answered.add(index);
          return Response.json({ text: `第${index}段。` });
        });
        return { fetch, asked };
      }

      test("is given no more of the audio once trouble has outlasted the retries for several of its chunks and most of what it finished", async () => {
        const { fetch, asked } = siliconflowFor("all");
        const stop = await stoppedShort(
          recognise(fetch, twenty, siliconflow, { handOver: true }).done,
        );
        expect(stop.code).toBe("asr_failed");
        // Four side by side, two more as the first ones gave up, and then no more.
        expect(asked.size).toBeLessThanOrEqual(6);
        expect(stop.unfinished.left).toEqual([span(twenty, 0, 19)]);
        expect(lines.some((line) => line.includes("不再接新的段"))).toBe(true);
      });

      test("the first chunks to fail before anything else is back do not stop it", async () => {
        // Dropped connections: waited out without slowing the others down, so these two are
        // given up while nothing has come back yet.
        const dropped = (): Response => {
          throw new TypeError("socket closed");
        };
        const { fetch, asked } = siliconflowFor(new Set([0, 1]), { slowMs: 150, failing: dropped });
        const stop = await stoppedShort(recognise(fetch, twenty, siliconflow).done);
        expect(asked.size).toBe(20);
        expect(stop.unfinished.left).toEqual([span(twenty, 0, 1)]);
      });

      test("answers the provider does give, a request turned down however often, stop nothing", async () => {
        const turnedDown = () => Response.json({ code: "InvalidParameter" }, { status: 400 });
        const half = new Set([0, 2, 4, 6, 8, 10, 12, 14, 16, 18]);
        const { fetch, asked } = siliconflowFor(half, { failing: turnedDown });
        await stoppedShort(recognise(fetch, twenty, siliconflow).done);
        expect(asked.size).toBe(20);
      });

      test("an outage that begins after twelve chunks came back is noticed from the latest ones", async () => {
        const { fetch, asked } = siliconflowFor(new Set(), { outageAfter: 12 });
        const stop = await stoppedShort(
          recognise(fetch, twenty, siliconflow, { handOver: true }).done,
        );
        expect(stop.code).toBe("asr_failed");
        // Not every chunk after it waits out its retries: the last ones are never sent.
        expect(asked.size).toBeLessThan(20);
        expect(lines.some((line) => line.includes("不再接新的段"))).toBe(true);
      });

      test("three failing side by side stop it only when a backup is there to take the rest", async () => {
        const wave = new Set([5, 6, 7]);
        // The three drop their connections and give up while the slower chunks around them are
        // still out: three failures in a row among the latest finished.
        const dropped = (): Response => {
          throw new TypeError("socket closed");
        };
        const options = { slowMs: 300, failing: dropped };
        // Alone, it keeps going: every chunk is sent, and only those three are missing.
        const alone = siliconflowFor(wave, options);
        const kept = await stoppedShort(recognise(alone.fetch, twenty, siliconflow).done);
        expect(alone.asked.size).toBe(20);
        expect(kept.unfinished.left).toEqual([span(twenty, 5, 7)]);
        // With a backup to hand over to, it stops and leaves the rest to it.
        const paired = siliconflowFor(wave, options);
        const handed = await stoppedShort(
          recognise(paired.fetch, twenty, siliconflow, { handOver: true }).done,
        );
        expect(paired.asked.size).toBeLessThan(20);
        expect(handed.unfinished.left.at(-1)?.endMs).toBe(twenty.plan.at(-1)?.endMs);
      });

      test("trouble here and there among chunks that come back stops nothing", async () => {
        const { fetch, asked } = siliconflowFor(new Set([0, 7, 14]));
        const stop = await stoppedShort(recognise(fetch, twenty, siliconflow).done);
        expect(asked.size).toBe(20);
        expect(stop.unfinished.left).toEqual([span(twenty, 0), span(twenty, 7), span(twenty, 14)]);
        expect(lines.some((line) => line.includes("不再接新的段"))).toBe(false);
      });
    });

    test("chunks with sound that 百炼 hears no voice in, one after another, do not stop it: they say nothing about its state", async () => {
      const refused = () =>
        Response.json({ code: "CLIENT_ERROR", message: "no speech" }, { status: 400 });
      const { fetch, asked } = providers(six, { 1: refused, 2: refused });
      const stop = await stoppedShort(recognise(fetch, six, credentials, { lanes: 1 }).done);
      // Each asked once, and every chunk after them still asked.
      expect(asked).toEqual([0, 1, 2, 3, 4, 5]);
      expect(stop.unfinished.left).toEqual([span(six, 1, 2)]);
    });

    test("a chunk the first recognizer failed at that the next one hears nothing in stays missing, counts as missing, and the takeover says so", async () => {
      const one = providers(six, { 0: invalid }, undefined, "");
      const first = await stoppedShort(recognise(one.fetch, six, credentials).done);
      const after = await stoppedShort(
        recognise(one.fetch, six, backup, { unfinished: first.unfinished }).done,
      );
      // Each recognizer says what it found itself; what is missing stays the first one's doing.
      expect(after.detail).toBe("硅基流动在前面没识别出来的段里也没识别出文字");
      const result = after.unfinished.settle();
      expect(result.gaps).toEqual([span(six, 0)]);
      expect(result.tookOver).toEqual({ spans: [], all: false, emptied: [span(six, 0)] });
      expect(result.engine).toBe(BOTH);

      // Two such chunks are a third of the audio: too much, and the failure is the real one.
      const two = providers(six, { 0: invalid, 3: invalid }, undefined, "");
      const stop = await stoppedShort(recognise(two.fetch, six, credentials).done);
      const again = await stoppedShort(
        recognise(two.fetch, six, backup, { unfinished: stop.unfinished }).done,
      );
      expect(() => again.unfinished.settle()).toThrow(
        expect.objectContaining({
          code: "asr_failed",
          detail: "百炼返回 HTTP 400（InvalidParameter）",
        }),
      );
    });

    test("a backup refused for its account leaves what it was to fill as if there were no backup", async () => {
      const broke = () => Response.json({ code: "insufficient_quota" }, { status: 402 });
      const one = providers(six, { 0: invalid }, undefined, broke);
      const first = await stoppedShort(recognise(one.fetch, six, credentials).done);
      // One piece at a time: refused at the first, it never starts the others.
      const after = await stoppedShort(
        recognise(one.fetch, six, backup, { unfinished: first.unfinished, lanes: 1 }).done,
      );
      expect(after.code).toBe("asr_quota_exceeded");
      expect(one.sent).toHaveLength(1);
      // One chunk in six missing is not too much: the transcript is what the primary made.
      const result = after.unfinished.settle();
      expect(result.gaps).toEqual([span(six, 0)]);
      expect(texts(result.segments)).toEqual(["甲1。", "甲2。", "甲3。", "甲4。", "甲5。"]);
      expect(result.tookOver).toBeUndefined();
      expect(result.engine).toBe("dashscope/qwen-audio-3.1-asr-flash");

      // What the primary's own account left is still the failure, the backup refused as well.
      const both = providers(six, { 5: arrears }, undefined, broke);
      const stop = await stoppedShort(recognise(both.fetch, six, credentials).done);
      const refused = await stoppedShort(
        recognise(both.fetch, six, backup, { unfinished: stop.unfinished }).done,
      );
      expect(() => refused.unfinished.settle()).toThrow(
        expect.objectContaining({ code: "asr_quota_exceeded" }),
      );
    });

    test("with no recognizer left, what came back is the transcript and what is missing its gaps, up to a fifth of the audio; more is the failure", async () => {
      const one = providers(six, { 0: invalid });
      const small = await stoppedShort(recognise(one.fetch, six, credentials).done);
      const result = small.unfinished.settle();
      expect(texts(result.segments)).toEqual(["甲1。", "甲2。", "甲3。", "甲4。", "甲5。"]);
      expect(result.gaps).toEqual([span(six, 0)]);
      expect(result.engine).toBe("dashscope/qwen-audio-3.1-asr-flash");
      expect(result.tookOver).toBeUndefined();
      // The log says where, never what.
      expect(lines.some((line) => line.includes("记为缺失") && line.includes("00:00–01:"))).toBe(
        true,
      );

      const two = providers(six, { 0: invalid, 3: invalid });
      const large = await stoppedShort(recognise(two.fetch, six, credentials).done);
      expect(() => large.unfinished.settle()).toThrow(
        expect.objectContaining({
          code: "asr_failed",
          detail: "百炼返回 HTTP 400（InvalidParameter）",
        }),
      );
      // Settling is once: the work is gone after it.
      expect(() => large.unfinished.settle()).toThrow(
        expect.objectContaining({ code: "internal" }),
      );
    });

    test("a sentence never runs across a gap: what was said before it ends there", async () => {
      // The second chunk ends mid-sentence; the third, which would have finished it, is missing.
      const unfinishedSentence = () =>
        Response.json({ output: { text: "…", sentence: { words: [word(0, 1_000, "甲1")] } } });
      const { fetch } = providers(six, { 1: unfinishedSentence, 2: invalid });
      const stop = await stoppedShort(recognise(fetch, six, credentials).done);
      const result = stop.unfinished.settle();
      const gap = span(six, 2);
      expect(result.gaps).toEqual([gap]);
      expect(texts(result.segments)).toEqual(["甲0。", "甲1", "甲3。", "甲4。", "甲5。"]);
      expect(result.segments[1]?.endMs).toBeLessThanOrEqual(gap.startMs);
    });

    test("the text so far goes on from where the first recognizer was, and the progress does not drop", async () => {
      const twice = () =>
        Response.json({
          output: {
            text: "…",
            sentence: { words: [word(0, 1_000, "甲0一", "。"), word(2_000, 3_000, "甲0二", "。")] },
          },
        });
      const { fetch } = providers(four, { 0: twice, 1: invalid });
      const first = recognise(fetch, four, credentials);
      const stop = await stoppedShort(first.done);
      // The second chunk is out, so only the first one's settled sentence could be read.
      expect(first.partials.map(texts)).toEqual([["甲0一。"]]);
      const second = recognise(fetch, four, backup, { unfinished: stop.unfinished });
      const result = await second.done;
      const shown = [...first.partials, ...second.partials];
      expect(second.partials.length).toBeGreaterThan(0);
      shown.forEach((sentences, i) => {
        const before = shown[i - 1] ?? [];
        expect(sentences.slice(0, before.length)).toStrictEqual(before);
        expect(result.segments.slice(0, sentences.length)).toStrictEqual(sentences);
      });
      expect(second.progress[0]).toBeGreaterThanOrEqual(first.progress.at(-1) ?? 100);
      expect(second.progress.every((n, i) => i === 0 || n >= (second.progress[i - 1] ?? 0))).toBe(
        true,
      );
      expect(second.progress.at(-1)).toBe(100);
    });

    test("speakers from the pass the first recognizer started are given to what the next one heard, by time", async () => {
      const turns = () =>
        Response.json({
          transcripts: [
            {
              sentences: [
                { begin_time: 0, end_time: 200_000, text: "…", speaker_id: 4 },
                { begin_time: 200_000, end_time: 400_000, text: "…", speaker_id: 2 },
              ],
            },
          ],
        });
      const { fetch, seen } = providers(four, { 2: invalid }, { result: turns });
      const stop = await stoppedShort(recognise(fetch, four, credentials, { speakers: true }).done);
      const result = await recognise(fetch, four, backup, {
        unfinished: stop.unfinished,
        speakers: false,
      }).done;
      const segments = result.speakers ? await result.speakers.ready : result.segments;
      expect(seen.filter((s) => s.url === SUBMIT)).toHaveLength(1);
      expect(segments?.at(0)).toMatchObject({ text: "甲0。", speaker: 0 });
      expect(segments?.at(-1)).toMatchObject({ text: "甲3。", speaker: 1 });
      const middle = (segments ?? []).filter((s) => s.text === "备用。");
      // Each takes the voice it overlaps most.
      const firstVoice = (s: SegmentInput) =>
        Math.min(s.endMs, 200_000) - s.startMs >= s.endMs - Math.max(s.startMs, 200_000);
      for (const s of middle) expect(s.speaker).toBe(firstVoice(s) ? 0 : 1);
      expect(new Set(middle.map((s) => s.speaker))).toEqual(new Set([0, 1]));
    });

    test("the pass goes on while what was left waits for the next recognizer, and cancelling ends it", async () => {
      const { fetch, seen } = providers(four, { 2: invalid }, { statuses: ["RUNNING"] });
      const stop = await stoppedShort(recognise(fetch, four, credentials, { speakers: true }).done);
      const checks = () => seen.filter((s) => s.url === TASK).length;
      const before = checks();
      await Bun.sleep(40);
      expect(checks()).toBeGreaterThan(before);
      stop.unfinished.cancel();
      await Bun.sleep(10);
      const after = seen.length;
      await Bun.sleep(40);
      expect(seen.length).toBe(after);
      // Cancelled is cancelled: nothing is left to settle.
      expect(() => stop.unfinished.settle()).toThrow(expect.objectContaining({ code: "internal" }));
    });

    test("a recognizer that cannot even be asked leaves what it was handed as it was", async () => {
      const { fetch, seen } = providers(six, { 0: invalid });
      const stop = await stoppedShort(recognise(fetch, six, credentials).done);
      const unsafe: Credentials = {
        provider: "openai_compatible",
        baseUrl: "http://192.168.1.2:8000/v1",
        model: "whisper-1",
        apiKey: "sk-unsafe",
      };
      const count = seen.length;
      const again = await stoppedShort(
        recognise(fetch, six, unsafe, { unfinished: stop.unfinished }).done,
      );
      expect(again.code).toBe("asr_failed");
      expect(seen.length).toBe(count);
      expect(again.unfinished.left).toEqual([span(six, 0)]);
      const result = again.unfinished.settle();
      expect(result.gaps).toEqual([span(six, 0)]);
      expect(texts(result.segments)).toEqual(["甲1。", "甲2。", "甲3。", "甲4。", "甲5。"]);
    });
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
    let hushedSecond = { path: "", durationMs: 0 };
    let warn: Mock<typeof console.warn>;
    /** 70 s of tone, a pause, 60 s of tone (at `level`): two chunks for 百炼, the second the shorter. */
    async function twoTones(name: string, level = "") {
      const graph =
        `sine=f=440:d=70[a];anullsrc=r=44100:cl=mono:d=1[b];sine=f=660:d=60${level}[c];` +
        "[a][b][c]concat=n=3:v=0:a=1[out]";
      const made = Bun.spawnSync([
        tools.ffmpeg,
        ...["-v", "error", "-filter_complex", graph, "-map", "[out]", join(dir, `${name}.wav`)],
      ]);
      expect(made.exitCode).toBe(0);
      const work = join(dir, name);
      await Bun.write(join(work, ".keep"), "");
      const prepared = await prepareAudio(
        tools,
        join(dir, `${name}.wav`),
        work,
        600_000,
        new AbortController().signal,
      );
      return { path: prepared.audioPath, durationMs: prepared.durationMs };
    }
    beforeAll(async () => {
      twoChunks = await twoTones("two");
      // The second tone under the level of an ordinary pause, though not dead silence.
      hushedSecond = await twoTones("hushed-second", ",volume=-25dB");
    });
    beforeEach(() => {
      warn = spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => warn.mockRestore());
    const logged = () => warn.mock.calls.map((call) => String(call[0]));

    /**
     * 百炼 answering each of the two chunks its own way (null: with the usual words), told apart
     * by the audio sent for them: the second chunk is the smaller. 硅基流动, when asked, answers `backupText`.
     */
    function twoAnswers(
      first: (() => Response) | null,
      second: (() => Response) | null,
      backupText = "备用。",
    ) {
      const route = bailian({ statuses: ["RUNNING"] });
      // The chunks' sizes, from the requests that recognise them (inline, or uploaded first).
      const uploads = new Map<string, number>();
      const sizes = new Set<number>();
      return fakeFetch(async (request) => {
        if (request.url.startsWith("https://api.siliconflow.cn/")) {
          return Response.json({ text: backupText });
        }
        if (request.url.startsWith(OSS)) {
          const form = request.body as FormData;
          uploads.set(String(form.get("key")), (form.get("file") as File).size);
        }
        if (request.url === GENERATION) {
          const mine =
            inlineBytes(request.body) ??
            uploads.get(/oss:\/\/([^"]+)/.exec(String(request.body))?.[1] ?? "") ??
            -1;
          sizes.add(mine);
          while (sizes.size < 2) await Bun.sleep(1);
          const answer = mine === Math.min(...sizes) ? second : first;
          if (answer) return answer();
        }
        return route(request);
      });
    }

    const stoppedShort = async (done: Promise<unknown>) => {
      const error = await done.then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(UnfinishedRecognition);
      return error as UnfinishedRecognition;
    };
    const UNHEARD = "百炼说有声音的一段里没有人声（HTTP 400 CLIENT_ERROR）";
    // Where the second chunk is: after the first tone and its pause, to the end.
    const SECOND = /01:1\d–02:1\d/;

    test("百炼 answers a chunk without words: that chunk is empty, the rest is the transcript", async () => {
      const { fetch, seen } = twoAnswers(null, wordless);
      const result = await run(fetch, undefined, twoChunks).done;
      result.speakers?.cancel();
      expect(result.segments).toStrictEqual(plain);
      expect(result.gaps).toBeUndefined();
      expect(generations(seen)).toBe(2);
      // One log line: how many chunks were empty, of how many, and where; never what.
      expect(logged()).toHaveLength(1);
      expect(logged()[0]).toMatch(/^百炼有 1 段没有识别出文字（共 2 段），按没有人说话处理：/);
      expect(logged()[0]).toMatch(SECOND);
    });

    test("百炼 turns away a chunk that holds sound: not asked again (the same request gets the same answer), it is left for the next recognizer", async () => {
      const { fetch, seen } = twoAnswers(null, refusal);
      const stop = await stoppedShort(run(fetch, undefined, twoChunks).done);
      expect(stop).toMatchObject({ code: "asr_failed", detail: UNHEARD });
      // Each chunk once.
      expect(generations(seen)).toBe(2);
      expect(stop.unfinished.left).toHaveLength(1);
      expect(
        logged().some((line) => line.includes("有声音却没有听出文字") && SECOND.test(line)),
      ).toBe(true);
      // With no recognizer left it is marked missing, however much of the audio it is: a
      // recognizer that answered "nobody speaks" will not answer otherwise next time.
      const result = stop.unfinished.settle();
      result.speakers?.cancel();
      expect(result.segments).toStrictEqual(plain);
      expect(result.gaps).toEqual([...stop.unfinished.left]);
    });

    test("a chunk 百炼 hears no voice in goes to the next recognizer: its words are used, and its silence agrees, so there is no gap", async () => {
      for (const [backupText, more] of [
        ["", false],
        ["备用。", true],
      ] as const) {
        const { fetch } = twoAnswers(null, refusal, backupText);
        const stop = await stoppedShort(run(fetch, undefined, twoChunks).done);
        const next = transcribe(
          {
            fetch,
            userAgent: "test",
            dashscopeChunkMs: CHUNK_MS,
            tools,
            concurrency: 4,
            retryTimeScale: 0.001,
          },
          twoChunks,
          {
            provider: "siliconflow",
            baseUrl: null,
            model: "FunAudioLLM/SenseVoiceSmall",
            apiKey: KEY,
          },
          new AbortController().signal,
          () => {},
          undefined,
          { unfinished: stop.unfinished },
        );
        const result = await next;
        result.speakers?.cancel();
        expect(result.gaps).toBeUndefined();
        expect(result.segments.slice(0, 2)).toStrictEqual(plain);
        expect(result.segments.length > 2).toBe(more);
      }
    });

    test("百炼 turning away a chunk quieter than a pause is believed: not asked again, no gap", async () => {
      const { fetch, seen } = twoAnswers(null, refusal);
      const result = await run(fetch, undefined, hushedSecond).done;
      result.speakers?.cancel();
      expect(result.segments).toStrictEqual(plain);
      expect(result.gaps).toBeUndefined();
      expect(generations(seen)).toBe(2);
    });

    test("百炼 turns away one chunk and finds no words in the other: the refusal is the failure", async () => {
      const { fetch } = twoAnswers(refusal, wordless);
      const stop = await stoppedShort(run(fetch, undefined, twoChunks).done);
      expect(stop).toMatchObject({ code: "asr_failed", detail: UNHEARD });
      expect(() => stop.unfinished.settle()).toThrow(
        expect.objectContaining({ code: "asr_failed", detail: UNHEARD }),
      );
    });

    test("another kind of 400 is a failure of that chunk, and counts as missing", async () => {
      const invalid = () => Response.json({ code: "InvalidParameter" }, { status: 400 });
      const { fetch } = twoAnswers(null, invalid);
      const stop = await stoppedShort(run(fetch, undefined, twoChunks).done);
      expect(stop).toMatchObject({
        code: "asr_failed",
        detail: "百炼返回 HTTP 400（InvalidParameter）",
      });
      // Nearly half the audio: too much to pass off as the transcript.
      expect(() => stop.unfinished.settle()).toThrow(
        expect.objectContaining({ detail: "百炼返回 HTTP 400（InvalidParameter）" }),
      );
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
        { fetch, userAgent: "test", dashscopeChunkMs: CHUNK_MS, tools, concurrency: 4 },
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
      {
        fetch,
        userAgent: "test",
        dashscopeChunkMs: CHUNK_MS,
        tools,
        concurrency: 4,
        retryTimeScale: 0.001,
      },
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

  describe("text so far", () => {
    test("百炼: only the unbroken run of finished chunks from the start is handed over, its last sentence held back", async () => {
      // Tones of 70, 80, 90 and 100 s: four chunks, told apart by the size of their audio.
      const audio = await tones("four", [70, 80, 90, 100], 1);
      // The first chunk ends in mid-sentence: "甲二" goes on with the second chunk's "乙一。".
      const said = [
        [word(0, 1_000, "甲一", "。"), word(2_000, 3_000, "甲二")],
        [word(1_000, 2_000, "乙一", "。"), word(3_000, 4_000, "乙二", "。")],
        [word(0, 1_000, "丙一", "。"), word(2_000, 3_000, "丙二", "。")],
        [word(0, 1_000, "丁一", "。")],
      ];
      const door = doors(4);
      const sizes = new Map<string, number>();
      const route = bailian({ statuses: ["RUNNING"] });
      const { fetch } = fakeFetch(async (request) => {
        if (request.url !== GENERATION) return route(request);
        const bytes = inlineBytes(request.body) ?? -1;
        const key = `inline-${bytes}`;
        sizes.set(key, bytes);
        const index = await chunkOf(sizes, key, 4);
        await door.wait(index);
        const words = said[index] ?? [];
        return Response.json({ output: { text: "…", sentence: { words } } });
      });
      const progress: number[] = [];
      const partials: SegmentInput[][] = [];
      const done = transcribe(
        {
          fetch,
          userAgent: "test",
          dashscopeChunkMs: CHUNK_MS,
          tools,
          concurrency: 4,
          diarizeTimeScale: 0.001,
        },
        audio,
        credentials,
        new AbortController().signal,
        (n) => progress.push(n),
        (sentences) => partials.push([...sentences]),
      );
      const texts = () => partials.map((sentences) => sentences.map((s) => s.text));
      // The third chunk comes back first: nothing can be shown, the start is still out.
      door.open(2);
      await until(() => progress.length === 2);
      expect(partials).toEqual([]);
      // Then the first: its finished sentence, not the one that is cut off.
      door.open(0);
      await until(() => progress.length === 3);
      expect(texts()).toEqual([["甲一。"]]);
      // The second closes the gap up to the third: everything but the last sentence so far.
      door.open(1);
      await until(() => progress.length === 4);
      expect(texts()).toEqual([["甲一。"], ["甲一。", "甲二乙一。", "乙二。", "丙一。"]]);
      door.open(3);
      const result = await done;
      result.speakers?.cancel();
      // The last chunk makes it the transcript itself: nothing more is handed over.
      expect(partials).toHaveLength(2);
      expect(result.segments.map((s) => s.text)).toEqual([
        ...["甲一。", "甲二乙一。", "乙二。"],
        ...["丙一。", "丙二。", "丁一。"],
      ]);
      // What was handed over is the transcript's own beginning, times included.
      for (const sentences of partials) {
        expect(result.segments.slice(0, sentences.length)).toStrictEqual(sentences);
      }
      const across = result.segments[1];
      expect(across?.startMs).toBe(2_000);
      expect(across?.endMs).toBeGreaterThan(70_000);
    });

    test("OpenAI-compatible, through createPlatforms: whole chunks in order, nothing twice", async () => {
      // Tones of 11, 13, 15 and 17 s: four chunks, told apart by the size of their WAV.
      const audio = await tones("short-four", [11, 13, 15, 17], 0.5);
      const said = ["一。二。", "", "三。", "四。"];
      // The chunk without words is one log line at the end; not this test's subject.
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const door = doors(4);
      const sizes = new Map<string, number>();
      let asked = 0;
      const { fetch } = fakeFetch(async (request) => {
        const mine = `request-${asked++}`;
        sizes.set(mine, ((request.body as FormData).get("file") as File).size);
        const index = await chunkOf(sizes, mine, 4);
        await door.wait(index);
        return Response.json({ text: said[index] ?? "" });
      });
      const progress: number[] = [];
      const partials: SegmentInput[][] = [];
      const done = createPlatforms({
        fetch,
        ffmpegPath: tools.ffmpeg,
        ffprobePath: tools.ffprobe,
        asrConcurrency: 4,
      }).transcribe(
        audio,
        {
          provider: "siliconflow",
          baseUrl: null,
          model: "FunAudioLLM/SenseVoiceSmall",
          apiKey: KEY,
        },
        new AbortController().signal,
        (n) => progress.push(n),
        (sentences) => partials.push([...sentences]),
      );
      const texts = () => partials.map((sentences) => sentences.map((s) => s.text));
      // The first chunk's two sentences are both complete: neither waits.
      door.open(0);
      await until(() => progress.length === 2);
      expect(texts()).toEqual([["一。", "二。"]]);
      // The second chunk has no words, and the fourth has the third before it still out: the
      // text has not grown, so nothing is handed over again.
      door.open(1);
      await until(() => progress.length === 3);
      door.open(3);
      await until(() => progress.length === 4);
      expect(texts()).toEqual([["一。", "二。"]]);
      door.open(2);
      const result = await done.finally(() => warn.mockRestore());
      expect(partials).toHaveLength(1);
      expect(result.segments.map((s) => s.text)).toEqual(["一。", "二。", "三。", "四。"]);
      expect(result.segments.slice(0, 2)).toStrictEqual(partials[0] as SegmentInput[]);
    });
  });

  test("OpenAI-compatible: WAV upload, text shared out over the chunk", async () => {
    const { fetch, seen } = fakeFetch(() => Response.json({ text: "你好呀。再见了。" }));
    const result = await transcribe(
      { fetch, userAgent: "test", dashscopeChunkMs: CHUNK_MS, tools, concurrency: 4 },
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

  test("火山引擎: no more than 3 chunks out at a time, however many lanes the server has", async () => {
    // Five tones of 100 s, a chunk each.
    const long = await tones("volc-lanes", [100, 100, 100, 100, 100], 1);
    let out = 0;
    let most = 0;
    const { fetch, seen } = fakeFetch(async () => {
      most = Math.max(most, ++out);
      await Bun.sleep(20);
      out--;
      return Response.json(
        { result: { text: "", utterances: [] } },
        { headers: { "X-Api-Status-Code": "20000000" } },
      );
    });
    await transcribe(
      { fetch, userAgent: "test", dashscopeChunkMs: CHUNK_MS, tools, concurrency: 8 },
      long,
      { provider: "volcengine_speech", baseUrl: null, model: "bigmodel-flash", apiKey: KEY },
      new AbortController().signal,
      () => {},
      undefined,
      { log: () => {} },
    );
    expect(seen).toHaveLength(5);
    expect(most).toBe(3);
  });

  test("火山引擎: MP3 inline, every word timed, sentences cut at its punctuation; no speakers to tell", async () => {
    const { fetch, seen } = fakeFetch(() =>
      Response.json(
        {
          result: {
            text: "你好。再见。",
            utterances: [
              {
                start_time: 100,
                end_time: 4_800,
                text: "你好。再见。",
                words: [
                  { text: "你好", start_time: 100, end_time: 900 },
                  { text: "再见", start_time: 3_200, end_time: 4_800 },
                ],
              },
            ],
          },
        },
        { headers: { "X-Api-Status-Code": "20000000" } },
      ),
    );
    const result = await transcribe(
      { fetch, userAgent: "test", dashscopeChunkMs: CHUNK_MS, tools, concurrency: 4 },
      { ...audio, speakers: true },
      { provider: "volcengine_speech", baseUrl: null, model: "bigmodel-flash", apiKey: KEY },
      new AbortController().signal,
      () => {},
    );
    expect(seen.map((s) => s.url)).toEqual([
      "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash",
    ]);
    const sent = JSON.parse(String(seen[0]?.body)) as { audio: { data: string } };
    // The chunk's MP3 (its ID3 tag first), not some other encoding of it.
    const mp3 = Buffer.from(sent.audio.data, "base64");
    expect(mp3.subarray(0, 3).toString("latin1")).toBe("ID3");
    expect(mp3.byteLength).toBeGreaterThan(10_000);
    expect(result.segments).toEqual(plain);
    expect(result.engine).toBe("volcengine_speech/bigmodel-flash");
    expect(result.speakersMissing).toBe("这个语音识别服务不能区分说话人");
  });

  test("ElevenLabs: the MP3 chunk, every word timed, sentences cut at its punctuation", async () => {
    const { fetch, seen } = fakeFetch(() =>
      Response.json({
        text: "你好。再见。",
        words: [
          { text: "你好。", type: "word", start: 0.1, end: 0.9 },
          { text: "", type: "spacing", start: 0.9, end: 3.2 },
          { text: "再见。", type: "word", start: 3.2, end: 4.8 },
        ],
      }),
    );
    const result = await transcribe(
      { fetch, userAgent: "test", dashscopeChunkMs: CHUNK_MS, tools, concurrency: 4 },
      audio,
      { provider: "elevenlabs", baseUrl: null, model: "scribe_v2", apiKey: KEY },
      new AbortController().signal,
      () => {},
    );
    expect(seen.map((s) => s.url)).toEqual(["https://api.elevenlabs.io/v1/speech-to-text"]);
    const file = (seen[0]?.body as FormData | undefined)?.get("file") as File;
    expect(new TextDecoder().decode((await file.bytes()).slice(0, 3))).toBe("ID3");
    expect(result.segments).toEqual(plain);
    expect(result.engine).toBe("elevenlabs/scribe_v2");
  });

  describe("whisper that times its own sentences", () => {
    const groq = (model: string): Credentials => ({
      provider: "openai_compatible",
      baseUrl: "https://api.groq.com/openai/v1",
      model,
      apiKey: KEY,
    });

    test("on Groq: its sentence times, moved to where the chunk is, and long chunks", async () => {
      const long = await tones("whisper-long", [15, 15, 15], 1);
      const { fetch, seen } = fakeFetch(() =>
        Response.json({
          text: "一。二。",
          segments: [
            { start: 1.5, end: 3.25, text: " 一。" },
            { start: 40, end: 44.5, text: " 二。" },
          ],
        }),
      );
      const result = await transcribe(
        { fetch, userAgent: "test", dashscopeChunkMs: CHUNK_MS, tools, concurrency: 4 },
        long,
        groq("whisper-large-v3-turbo"),
        new AbortController().signal,
        () => {},
      );
      // 48 s of audio in one request: chunks are not cut at 20 s.
      expect(seen).toHaveLength(1);
      expect((seen[0]?.body as FormData | undefined)?.get("response_format")).toBe("verbose_json");
      expect(result.segments).toEqual([
        { startMs: 1_500, endMs: 3_250, text: "一。" },
        { startMs: 40_000, endMs: 44_500, text: "二。" },
      ]);
    });

    test("another model there keeps short chunks, estimated times and only model and file", async () => {
      const long = await tones("whisper-other", [15, 15, 15], 1);
      const { fetch, seen } = fakeFetch(() => Response.json({ text: "一。" }));
      await transcribe(
        { fetch, userAgent: "test", dashscopeChunkMs: CHUNK_MS, tools, concurrency: 4 },
        long,
        groq("distil-whisper-large-v3-en"),
        new AbortController().signal,
        () => {},
      );
      expect(seen.length).toBeGreaterThanOrEqual(3);
      for (const request of seen) {
        expect([...(request.body as FormData).keys()]).toEqual(["model", "file"]);
      }
    });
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
      { fetch, userAgent: "test", dashscopeChunkMs: CHUNK_MS, tools, concurrency: 4 },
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
      { fetch, userAgent: "test", dashscopeChunkMs: CHUNK_MS, tools, concurrency: 4 },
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

describe("slowPiece", () => {
  const times = (...ms: number[]) => new Map(ms.map((m, i) => [`piece-${i}`, m]));

  test("a piece that hung stands out: the slowest, with the median", () => {
    expect(slowPiece(times(9_000, 10_000, 11_000, 72_000))).toEqual({
      piece: "piece-3",
      slowest: "72.0s",
      median: "10.0s",
    });
  });

  test("nothing to say when no piece stands out, when all are quick, or when there are none", () => {
    expect(slowPiece(times(9_000, 10_000, 25_000))).toBeNull();
    expect(slowPiece(times(1_000, 1_000, 12_000))).toBeNull();
    expect(slowPiece(times())).toBeNull();
  });
});
