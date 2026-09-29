import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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

  test("百炼: the key goes to 百炼 only, never to OSS; word times become sentences", async () => {
    const { fetch, seen } = fakeFetch(({ url }) => {
      if (url.startsWith("https://dashscope.aliyuncs.com/api/v1/uploads")) {
        return Response.json({
          data: {
            policy: "p",
            signature: "s",
            upload_dir: "dashscope-instant/abc",
            upload_host: "https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com",
            oss_access_key_id: "id",
            x_oss_object_acl: "private",
            x_oss_forbid_overwrite: "true",
          },
        });
      }
      if (url.startsWith("https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com"))
        return new Response("");
      return Response.json({
        output: {
          text: "你好。再见。",
          sentence: {
            words: [
              { begin_time: 100, end_time: 900, text: "你好", punctuation: "。" },
              { begin_time: 3_200, end_time: 4_800, text: "再见", punctuation: "。" },
            ],
          },
        },
      });
    });
    const credentials: Credentials = {
      provider: "dashscope",
      baseUrl: null,
      model: "qwen-audio-3.0-asr-flash",
      apiKey: KEY,
    };
    const progress: number[] = [];
    const result = await transcribe(
      { fetch, userAgent: "test", tools, concurrency: 4 },
      audio,
      credentials,
      new AbortController().signal,
      (n) => progress.push(n),
    );
    expect(result.engine).toBe("dashscope/qwen-audio-3.0-asr-flash");
    expect(result.segments).toEqual([
      { startMs: 100, endMs: 900, text: "你好。" },
      { startMs: 3_200, endMs: 4_800, text: "再见。" },
    ]);
    expect(progress.at(-1)).toBe(100);
    const upload = seen.find(
      (s) =>
        s.url.includes("aliyuncs.com") &&
        s.method === "POST" &&
        !s.url.includes("dashscope.aliyuncs.com"),
    );
    expect(upload?.headers.get("authorization")).toBeNull();
    expect(
      seen
        .filter((s) => s.headers.get("authorization") === `Bearer ${KEY}`)
        .map((s) => new URL(s.url).host),
    ).toEqual(["dashscope.aliyuncs.com", "dashscope.aliyuncs.com"]);
    const generation = seen.at(-1);
    expect(generation?.headers.get("x-dashscope-ossresourceresolve")).toBe("enable");
    expect(String(generation?.body)).toContain('"data":"oss://dashscope-instant/abc/');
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
