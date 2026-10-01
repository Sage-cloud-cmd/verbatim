import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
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

function fakeFetch(route: (seen: Seen) => Response) {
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

  const run = (fetch: typeof globalThis.fetch, signal = new AbortController().signal) => {
    const progress: number[] = [];
    const done = transcribe(
      { fetch, userAgent: "test", tools, concurrency: 4, diarizeTimeScale: 0.001 },
      audio,
      credentials,
      signal,
      (n) => progress.push(n),
    );
    return { done, progress };
  };

  test("百炼: word times become sentences, speakers from the diarization job land on them", async () => {
    // The job finishes only after the chunks, as it does with real audio.
    const route = bailian({ ready: () => progress.some((n) => n >= 99) });
    let doneBeforeSpeakers = false;
    const { fetch, seen } = fakeFetch((request) => {
      if (request.url === RESULT) doneBeforeSpeakers = progress.includes(100);
      return route(request);
    });
    const { done, progress } = run(fetch);
    const result = await done;
    expect(result.engine).toBe("dashscope/qwen-audio-3.0-asr-flash");
    expect(result.segments).toStrictEqual([
      { ...hello, speaker: 0 },
      { ...bye, speaker: 1 },
    ]);
    // Chunks drive progress up to 99; the last percent waits for the speakers.
    expect(progress.at(-1)).toBe(100);
    expect(doneBeforeSpeakers).toBe(false);
    const generation = seen.find((s) => s.url.endsWith("/multimodal-generation/generation"));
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

  test("an abort while waiting for diarization still aborts the transcript", async () => {
    const controller = new AbortController();
    const route = bailian({ statuses: ["RUNNING"] });
    const { fetch } = fakeFetch((seen) => {
      if (seen.url === TASK && progress.includes(99)) controller.abort();
      return route(seen);
    });
    const { done, progress } = run(fetch, controller.signal);
    await expect(done).rejects.toMatchObject({ code: "canceled" });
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
