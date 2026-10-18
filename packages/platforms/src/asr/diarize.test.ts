import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Credentials } from "@verbatim/core";
import {
  DASHSCOPE_DIARIZE_MODEL,
  diarizeDashscope,
  diarizeFailureReason,
  diarizeModelFor,
  turnsFromResult,
} from "./diarize";

const KEY = "sk-test-key-for-fakes";
const credentials: Credentials = {
  provider: "dashscope",
  baseUrl: null,
  model: "qwen-audio-3.1-asr-flash",
  apiKey: KEY,
};
const DS = "https://dashscope.aliyuncs.com";
const OSS = "https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com";
const TASK = `${DS}/api/v1/tasks/task-1`;
const RESULT =
  "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/r/1.json?Expires=1&Signature=abc";

type Seen = { url: string; method: string; headers: Headers; body: unknown };
type Route = (seen: Seen) => Response | undefined;

/** Scripted fetch that records requests and, like the real one, refuses an aborted signal. */
function fakeFetch(route: Route) {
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
    return route(request) ?? new Response("unexpected", { status: 404 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, seen };
}

type Script = {
  submit?: () => Response;
  /** `task_status` for each check in turn; the last one repeats. */
  statuses?: string[];
  task?: () => Response;
  resultUrl?: string;
  result?: () => Response;
};

/** 百炼 as a diarization job meets it. */
function bailian(script: Script = {}): Route {
  let checks = 0;
  return ({ url }) => {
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
      return (
        script.submit?.() ??
        Response.json({ output: { task_id: "task-1", task_status: "PENDING" } })
      );
    }
    if (url === TASK) {
      if (script.task) return script.task();
      const statuses = script.statuses ?? ["SUCCEEDED"];
      const status = statuses[Math.min(checks++, statuses.length - 1)];
      return Response.json({
        output: {
          task_id: "task-1",
          task_status: status,
          // A failed job explains itself; the explanation must never travel further.
          ...(status === "FAILED"
            ? { code: "InvalidFile.DecodeFailed", message: `${KEY} ${RESULT}` }
            : {}),
          results: [
            {
              file_url: "oss://x",
              transcription_url: script.resultUrl ?? RESULT,
              subtask_status: "SUCCEEDED",
            },
          ],
        },
      });
    }
    if (url === (script.resultUrl ?? RESULT)) {
      return (
        script.result?.() ??
        Response.json({
          transcripts: [
            {
              channel_id: 0,
              sentences: [
                { begin_time: 760, end_time: 3_240, text: "你好。", sentence_id: 1, speaker_id: 1 },
                { begin_time: 3_300, end_time: 5_000, text: "嗯。", sentence_id: 2, speaker_id: 0 },
              ],
            },
          ],
        })
      );
    }
    return undefined;
  };
}

describe("diarizeDashscope", () => {
  let dir = "";
  let audioPath = "";
  const audioBytes = new Uint8Array([0xff, 0xfb, 1, 2, 3, 4]);
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "vb-diarize-"));
    audioPath = join(dir, "audio.mp3");
    await writeFile(audioPath, audioBytes);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const run = (route: Route, signal = new AbortController().signal) => {
    const { fetch, seen } = fakeFetch(route);
    const done = diarizeDashscope(
      { fetch, userAgent: "test", timeScale: 0.001 },
      credentials,
      audioPath,
      signal,
    );
    return { done, seen };
  };

  test("the upload and the job use the filetrans model of the person's own recognizer", async () => {
    const { fetch, seen } = fakeFetch(bailian({ statuses: ["SUCCEEDED"] }));
    await diarizeDashscope(
      { fetch, userAgent: "test", timeScale: 0.001 },
      { ...credentials, model: "qwen-audio-3.0-asr-flash" },
      audioPath,
      new AbortController().signal,
    );
    expect(new URL(seen[0]?.url ?? "").searchParams.get("model")).toBe(
      "qwen-audio-3.0-asr-flash-filetrans",
    );
    const submit = seen.find((s) => s.url === `${DS}/api/v1/services/audio/asr/transcription`);
    expect(JSON.parse(String(submit?.body)).model).toBe("qwen-audio-3.0-asr-flash-filetrans");
  });

  test("uploads for the filetrans model, submits with diarization, waits, reads the result bare", async () => {
    const { done, seen } = run(bailian({ statuses: ["PENDING", "RUNNING", "SUCCEEDED"] }));
    expect(await done).toEqual([
      { startMs: 760, endMs: 3_240, speaker: 1 },
      { startMs: 3_300, endMs: 5_000, speaker: 0 },
    ]);

    const policy = new URL(seen[0]?.url ?? "");
    expect(policy.searchParams.get("model")).toBe("qwen-audio-3.1-asr-flash-filetrans");
    const upload = seen.find((s) => s.url.startsWith(OSS));
    const form = upload?.body as FormData;
    expect(await (form.get("file") as File).bytes()).toEqual(audioBytes);

    const submit = seen.find((s) => s.url === `${DS}/api/v1/services/audio/asr/transcription`);
    expect(submit?.method).toBe("POST");
    expect(JSON.parse(String(submit?.body))).toEqual({
      model: "qwen-audio-3.1-asr-flash-filetrans",
      input: { file_urls: [`oss://${form.get("key")}`] },
      parameters: { channel_id: [0], diarization_enabled: true },
    });
    expect(submit?.headers.get("x-dashscope-async")).toBe("enable");
    expect(submit?.headers.get("x-dashscope-ossresourceresolve")).toBe("enable");
    expect(submit?.headers.get("content-type")).toBe("application/json");

    expect(seen.filter((s) => s.url === TASK && s.method === "GET")).toHaveLength(3);
    const result = seen.find((s) => s.url === RESULT);
    expect(result?.headers.get("authorization")).toBeNull();
    expect(
      new Set(
        seen
          .filter((s) => s.headers.get("authorization") === `Bearer ${KEY}`)
          .map((s) => new URL(s.url).origin),
      ),
    ).toEqual(new Set([DS]));
  });

  test.each([
    ["plain http", "http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/r/1.json"],
    ["another host", "https://files.example.com/r/1.json"],
    ["a look-alike host", "https://x.aliyuncs.com.example.com/r/1.json"],
    ["a user name in the link", "https://u@dashscope-result-bj.oss-cn-beijing.aliyuncs.com/r"],
    ["a password in the link", "https://:p@dashscope-result-bj.oss-cn-beijing.aliyuncs.com/r"],
  ])("a result link on %s is refused, never fetched", async (_, link) => {
    const { done, seen } = run(bailian({ resultUrl: link }));
    await expect(done).rejects.toThrow();
    expect(seen.at(-1)?.url).toBe(TASK);
  });

  test("a task id that is not id-shaped never goes into a URL", async () => {
    const submit = () =>
      Response.json({ output: { task_id: "../uploads?x=1", task_status: "PENDING" } });
    const { done, seen } = run(bailian({ submit }));
    await expect(done).rejects.toThrow();
    expect(seen.some((s) => s.url.includes("/api/v1/tasks/"))).toBe(false);
  });

  test.each([
    [
      "a failed job",
      { statuses: ["RUNNING", "FAILED"] },
      "wait: diarization job FAILED (InvalidFile.DecodeFailed)",
    ],
    ["an unknown status", { statuses: ["EXPLODED"] }, "wait: diarization job EXPLODED"],
    [
      "a failed subtask",
      {
        task: () =>
          Response.json({
            output: {
              task_status: "SUCCEEDED",
              results: [{ subtask_status: "FAILED", code: "Audio.Silent", message: KEY }],
            },
          }),
      },
      "wait: diarization job FAILED (Audio.Silent)",
    ],
    [
      "a rejected key",
      {
        submit: () =>
          Response.json({ code: "InvalidApiKey", message: `bad key ${KEY}` }, { status: 401 }),
      },
      "submit: HTTP 401 (InvalidApiKey)",
    ],
    ["a server error", { submit: () => new Response("busy", { status: 503 }) }, "submit: HTTP 503"],
    ["a result that is not JSON", { result: () => new Response("<html>") }, "result: invalid"],
    [
      "a result link OSS refuses",
      {
        result: () =>
          new Response(`<Error><Code>InvalidArgument</Code><Message>${KEY}</Message></Error>`, {
            status: 400,
          }),
      },
      "result: HTTP 400 (InvalidArgument)",
    ],
  ] as [string, Script, string][])(
    "%s: a safe reason, no key, no link, no provider text",
    async (_, script, reason) => {
      const { done } = run(bailian(script));
      const error = await done.then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(Error);
      expect(diarizeFailureReason(error)).toBe(reason);
      for (const text of [String(error), (error as Error).message, diarizeFailureReason(error)]) {
        expect(text).not.toContain(KEY);
        expect(text).not.toContain("aliyuncs.com");
      }
    },
  );

  test("an abort between status checks stops the job's requests", async () => {
    const controller = new AbortController();
    const route = bailian({ statuses: ["RUNNING"] });
    let checks = 0;
    const { done, seen } = run((seen) => {
      if (seen.url === TASK && ++checks === 2) controller.abort();
      return route(seen);
    }, controller.signal);
    await expect(done).rejects.toMatchObject({ code: "canceled" });
    const count = seen.length;
    await Bun.sleep(50);
    expect(seen.length).toBe(count);
    expect(checks).toBe(2);
  });
});

describe("turnsFromResult", () => {
  test("keeps sentences with times and a whole-number speaker_id, skips the rest", () => {
    const sentence = (extra: Record<string, unknown>) => ({
      begin_time: 0,
      end_time: 1_000,
      text: "x",
      speaker_id: 0,
      ...extra,
    });
    const turns = turnsFromResult({
      transcripts: [
        {
          channel_id: 0,
          sentences: [
            sentence({ begin_time: 100, end_time: 900, speaker_id: 2 }),
            sentence({ speaker_id: undefined }),
            sentence({ speaker_id: "1" }),
            sentence({ speaker_id: 1.5 }),
            sentence({ speaker_id: -1 }),
            sentence({ begin_time: "0" }),
            sentence({ begin_time: 800, end_time: 700 }),
            "not a sentence",
          ],
        },
      ],
    });
    expect(turns).toEqual([{ startMs: 100, endMs: 900, speaker: 2 }]);
  });

  test.each([[null], [{}], [{ transcripts: {} }], [{ transcripts: [{ sentences: null }] }]])(
    "a file without transcripts is broken: %j",
    (payload) => {
      expect(() => turnsFromResult(payload)).toThrow();
    },
  );
});

test("who speaks when is told by the whole-file model of the recognizer's own family and version", () => {
  expect(diarizeModelFor("qwen-audio-3.1-asr-flash")).toBe("qwen-audio-3.1-asr-flash-filetrans");
  expect(diarizeModelFor("qwen-audio-3.2-asr-flash-2026-12-01")).toBe(
    "qwen-audio-3.2-asr-flash-filetrans",
  );
  expect(diarizeModelFor("qwen3-asr-flash")).toBe("qwen3-asr-flash-filetrans");
  expect(diarizeModelFor("something-else")).toBe(DASHSCOPE_DIARIZE_MODEL);
});
