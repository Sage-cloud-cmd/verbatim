import { describe, expect, test } from "bun:test";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { type McpToolName, mcpTools } from "@verbatim/contract";
import { groupParagraphs } from "@verbatim/core";
import { user } from "@verbatim/db";
import { testServer } from "../testing";
import {
  fakeLibrary,
  fakePipeline,
  fakeSegments,
  fakeTokens,
  fakeVideo,
  noUploadLinks,
} from "./fake-library";
import { dbPipeline, mcpEndpoint } from "./index";
import { createRateLimiter } from "./rate-limit";
import { toolHandlers } from "./tools";

const notes = {
  markdown: "## 要点\n- 开头 [00:05]\n- 结尾 [1:02:03]",
  revision: 1,
  edited: false,
  model: "deepseek-chat",
  stale: false,
  updatedAt: "2026-09-01T08:00:00.000Z",
};

function library() {
  return fakeLibrary([
    fakeVideo("alice", "a1", {}, fakeSegments(120), notes),
    fakeVideo("alice", "a2", {
      platform: "douyin",
      sourceUrl: "https://www.douyin.com/video/7400000000000000001",
      transcript: { state: "transcribing", progress: 40 },
      notes: { state: "waiting" },
    }),
    fakeVideo("alice", "a3", {
      platform: "youtube",
      sourceUrl: "https://www.youtube.com/watch?v=abcdefghijk",
      transcript: { state: "failed", error: { code: "asr_failed", detail: null } },
      notes: { state: "waiting" },
    }),
    fakeVideo("bob", "b1", {}, fakeSegments(20), notes),
  ]);
}

function endpoint() {
  return mcpEndpoint({
    library: library(),
    tokens: fakeTokens({ "alice-token": "alice", "bob-token": "bob" }),
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline(),
    publicOrigin: "https://verbatim.example.com",
    defaultWaitSeconds: 0,
  });
}

type RpcResult = {
  content: { type: string; text: string }[];
  structuredContent?: unknown;
  isError?: boolean;
};

/** A 2025-era JSON-RPC POST, the way DeepTutor and other older clients call. */
function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function callTool(
  handle: (request: Request) => Promise<Response>,
  name: McpToolName,
  args: Record<string, unknown>,
  token = "alice-token",
): Promise<RpcResult> {
  const response = await handle(
    post(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      { authorization: `Bearer ${token}` },
    ),
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as { result: RpcResult };
  return body.result;
}

describe("structuredContent matches the contract", () => {
  const cases: [McpToolName, Record<string, unknown>][] = [
    ["list_videos", {}],
    ["list_videos", { limit: 1, cursor: "1" }],
    ["search_videos", { query: "第 3 句" }],
    ["search_videos", { query: "视频" }],
    ["search_videos", { query: "没有这句话" }],
    ["transcribe_video", { url: "https://www.bilibili.com/video/BV1a1xxxxxxx" }],
    ["transcribe_video", { url: "https://www.bilibili.com/video/BV1zzzzzzzzz" }],
    ["transcribe_video", { url: "https://www.douyin.com/video/7400000000000000001" }],
    ["get_video_status", { video_id: "a2" }],
    ["get_video_status", { video_id: "a3" }],
    ["get_video_notes", { video_id: "a1" }],
    ["get_transcript", { video_id: "a1" }],
    ["get_transcript", { video_id: "a1", from_seconds: 300, to_seconds: 400, max_chars: 1000 }],
  ];
  for (const [name, args] of cases) {
    test(`${name} ${JSON.stringify(args)}`, async () => {
      const result = await callTool(endpoint(), name, args);
      expect(result.isError).toBeFalsy();
      expect(mcpTools[name].output.safeParse(result.structuredContent).success).toBe(true);
      expect(result.content[0]?.text.length).toBeGreaterThan(0);
    });
  }
});

test("an invented list cursor gives a safe first-page retry that can traverse the real library", async () => {
  const server = testServer();
  try {
    for (const id of ["alice", "bob"]) {
      server.db
        .insert(user)
        .values({ id, name: id, email: `${id}@example.test` })
        .run();
    }
    const ownIds: string[] = [];
    for (const [owner, suffix] of [
      ["alice", "1"],
      ["alice", "2"],
      ["bob", "3"],
    ] as const) {
      const { video } = await server.library.importFromExtension(owner, {
        kind: "subtitles",
        pageUrl: `https://www.bilibili.com/video/BV1ab411c7d${suffix}`,
        title: `Video ${suffix}`,
        language: "zh",
        segments: [{ startMs: 0, endMs: 1000, text: "Test transcript" }],
      });
      if (owner === "alice") ownIds.push(video.id);
    }
    const handle = mcpEndpoint({
      library: server.library,
      tokens: fakeTokens({ "alice-token": "alice" }),
      uploadLinks: server.uploadLinks.owner,
      pipeline: dbPipeline(server.db),
      publicOrigin: "https://v.example.com",
      defaultWaitSeconds: 0,
    });
    for (const cursor of [":first:", "private-invalid-cursor"]) {
      const result = await callTool(handle, "list_videos", { limit: 1, cursor });
      const text = result.content[0]?.text ?? "";
      const retryJson = /```json\s*([\s\S]*?)```/.exec(text)?.[1];
      const retry = retryJson ? JSON.parse(retryJson) : null;
      const ids: string[] = [];
      const sizes: number[] = [];
      if (retry) {
        let args = retry;
        for (let pages = 0; pages < 3; pages++) {
          const page = await callTool(handle, "list_videos", args);
          const parsed = mcpTools.list_videos.output.safeParse(page.structuredContent);
          if (!parsed.success) break;
          ids.push(...parsed.data.videos.map((video) => video.video_id));
          sizes.push(parsed.data.videos.length);
          if (parsed.data.next_cursor === null) break;
          args = { ...retry, cursor: parsed.data.next_cursor };
        }
      }
      expect({
        isError: result.isError,
        structured: result.structuredContent,
        leakedCursor: text.includes(cursor),
        retry,
        sizes,
        ids: ids.sort(),
      }).toEqual({
        isError: true,
        structured: undefined,
        leakedCursor: false,
        retry: { limit: 1 },
        sizes: [1, 1],
        ids: ownIds.sort(),
      });
    }
  } finally {
    server.cleanup();
  }
});

test("get_transcript pages cover the whole transcript exactly once and always end", async () => {
  // Repeated start times: paragraphs that begin together must never be split across pages.
  const segments = fakeSegments(900, (i) => `${"长句".repeat(30)}${i}`).map((segment) => ({
    ...segment,
    startMs: Math.floor(segment.startMs / 60_000) * 60_000,
  }));
  const lib = fakeLibrary([fakeVideo("alice", "long", {}, segments)]);
  const ctx = {
    library: lib,
    userId: "alice",
    publicOrigin: "https://v.example.com",
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline(),
    defaultWaitSeconds: 0,
  };
  const expected = groupParagraphs(segments).map((p) => p.text);

  const seen: string[] = [];
  let from = 0;
  for (let pages = 0; ; pages++) {
    expect(pages).toBeLessThan(expected.length + 1);
    const { structured } = await toolHandlers.get_transcript(ctx, {
      video_id: "long",
      from_seconds: from,
      max_chars: 1000,
    });
    seen.push(...structured.paragraphs.map((p) => p.text));
    if (structured.next_from_seconds === null) break;
    expect(structured.next_from_seconds).toBeGreaterThan(from);
    from = structured.next_from_seconds;
  }
  expect(seen.sort()).toEqual(expected.sort());
});

test("notes times, ranges too, link to where they start: on the original where it can jump, else on the video's page here", async () => {
  const markdown = "# 笔记标题\n\n## 小节 [00:09 ~ 00:34]\n- 要点 [01:05]";
  const lib = fakeLibrary([
    fakeVideo("alice", "bv", {}, fakeSegments(5), { ...notes, markdown }),
    fakeVideo(
      "alice",
      "dy",
      { platform: "douyin", sourceUrl: "https://www.douyin.com/video/7400000000000000001" },
      fakeSegments(5),
      { ...notes, markdown },
    ),
  ]);
  const ctx = {
    library: lib,
    userId: "alice",
    publicOrigin: "https://v.example.com",
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline(),
    defaultWaitSeconds: 0,
  };
  const bv = "https://www.bilibili.com/video/BV1bvxxxxxxx";
  const bilibili = await toolHandlers.get_video_notes(ctx, { video_id: "bv" });
  expect(bilibili.structured.markdown).toBe(
    `# 笔记标题\n\n## 小节 [00:09 ~ 00:34](${bv}?t=9)\n- 要点 [01:05](${bv}?t=65)`,
  );
  const douyin = await toolHandlers.get_video_notes(ctx, { video_id: "dy" });
  const page = "https://v.example.com/videos/dy";
  expect(douyin.structured.markdown).toBe(
    `# 笔记标题\n\n## 小节 [00:09 ~ 00:34](${page}?t=9000)\n- 要点 [01:05](${page}?t=65000)`,
  );
});

describe("every moment an answer shows can be followed to that moment", () => {
  /** Every `[mm:ss]` in a text, with the link right after it (null when there is none). */
  const moments = (text: string) =>
    [...text.matchAll(/\[((?:\d+:)?\d{2}:\d{2})\](?:\(([^)\s]+)\))?/g)].map((m) => ({
      at: m[1] ?? "",
      link: m[2] ?? null,
    }));
  /** `03:05` or `1:02:03` as milliseconds. */
  const ms = (at: string) => at.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) * 1000;

  const elsewhere: [string, Partial<Parameters<typeof fakeVideo>[2]>][] = [
    [
      "douyin",
      { platform: "douyin", sourceUrl: "https://www.douyin.com/video/7400000000000000001" },
    ],
    [
      "xiaoe",
      { platform: "xiaoe", sourceUrl: "https://app1.h5.xet.pomoho.com/p/course/video/v_1" },
    ],
    [
      "xuecheng",
      { platform: "xuecheng", sourceUrl: "https://img.ixuecheng.cn/upload/videos/a.mp4" },
    ],
    ["web", { platform: "web", sourceUrl: "https://media.example.org/talk.mp3" }],
    ["upload", { platform: "upload", sourceUrl: null }],
  ];
  test.each(elsewhere)(
    "%s, which cannot be opened at a time: the video's page here, at that moment",
    async (_, where) => {
      const ctx = {
        library: fakeLibrary([fakeVideo("alice", "v 1", where, fakeSegments(40))]),
        userId: "alice",
        publicOrigin: "https://v.example.test/",
        uploadLinks: noUploadLinks,
        pipeline: fakePipeline(),
        defaultWaitSeconds: 0,
      };
      const page = await toolHandlers.get_transcript(ctx, {
        video_id: "v 1",
        from_seconds: 0,
        max_chars: 8000,
      });
      const shown = moments(page.text);
      expect(shown.length).toBe(page.structured.paragraphs.length);
      for (const { at, link } of shown) {
        expect(link).toBe(`https://v.example.test/videos/v%201?t=${ms(at)}`);
      }
      expect(page.structured.paragraphs.map((p) => p.link)).toEqual(shown.map((m) => m.link));

      const found = await toolHandlers.search_videos(
        ctx,
        mcpTools.search_videos.input.parse({ query: "第 12 句", video_id: "v 1" }),
      );
      const context = found.structured.hits[0]?.context ?? [];
      expect(context.length).toBeGreaterThan(0);
      for (const p of context) {
        expect(p.link).toBe(
          `https://v.example.test/videos/v%201?t=${Math.floor(p.start_seconds) * 1000}`,
        );
      }
      expect(found.structured.hits[0]?.link).toBe("https://v.example.test/videos/v%201?t=67000");
    },
  );

  test("Bilibili and YouTube open the original at that moment", async () => {
    const youtube = "https://www.youtube.com/watch?v=abcdefghijk";
    const ctx = {
      library: fakeLibrary([
        fakeVideo("alice", "bv", {}, fakeSegments(40)),
        fakeVideo("alice", "yt", { platform: "youtube", sourceUrl: youtube }, fakeSegments(40)),
      ]),
      userId: "alice",
      publicOrigin: "https://v.example.test",
      uploadLinks: noUploadLinks,
      pipeline: fakePipeline(),
      defaultWaitSeconds: 0,
    };
    const read = (video_id: string) =>
      toolHandlers.get_transcript(ctx, { video_id, from_seconds: 0, max_chars: 8000 });
    for (const { at, link } of moments((await read("bv")).text)) {
      expect(link).toBe(`https://www.bilibili.com/video/BV1bvxxxxxxx?t=${ms(at) / 1000}`);
    }
    for (const { at, link } of moments((await read("yt")).text)) {
      expect(link).toBe(`${youtube}&t=${ms(at) / 1000}s`);
    }
  });
});

test("notes come with the pointer back to the transcript, outside the notes themselves", async () => {
  const ctx = {
    library: library(),
    userId: "alice",
    publicOrigin: "https://v.example.com",
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline(),
    defaultWaitSeconds: 0,
  };
  const result = await toolHandlers.get_video_notes(ctx, { video_id: "a1" });
  const [hint] = result.text.split("\n").filter((line) => line.includes("get_transcript"));
  expect(hint).toContain("from_seconds");
  expect(result.text.indexOf(hint ?? "\0")).toBeLessThan(result.text.indexOf("## AI 笔记"));
  expect(result.structured.markdown).not.toContain("get_transcript");
});

test("a transcript with speakers names them and says the numbers are not identities", async () => {
  const talk = fakeSegments(4).map((s) => ({ ...s, speaker: s.index < 2 ? 0 : 1 }));
  const lib = fakeLibrary([
    fakeVideo("alice", "talk", {}, talk, notes),
    fakeVideo("alice", "plain", {}, fakeSegments(4), notes),
  ]);
  const ctx = {
    library: lib,
    userId: "alice",
    publicOrigin: "https://v.example.com",
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline(),
    defaultWaitSeconds: 0,
  };
  const result = await toolHandlers.get_transcript(ctx, {
    video_id: "talk",
    from_seconds: 0,
    max_chars: 8000,
  });
  expect(result.structured.paragraphs.map((p) => p.speaker)).toEqual([0, 1]);
  const lines = result.text.split("\n").filter((line) => line.startsWith("["));
  expect(lines.map((line) => line.replace(/^\[[^\]]*\]\([^)]*\) /, "").slice(0, 6))).toEqual([
    "说话人 1：",
    "说话人 2：",
  ]);
  expect(result.text).toContain("编号不代表身份");

  const plain = await toolHandlers.get_transcript(ctx, {
    video_id: "plain",
    from_seconds: 0,
    max_chars: 8000,
  });
  expect(plain.text).toContain("没有标注说话人");
  expect(plain.text).not.toContain("说话人 1");
  expect(plain.structured.paragraphs.every((p) => !("speaker" in p))).toBe(true);
});

test("the tool a conversation about a new video starts with is listed first", async () => {
  // A client that gives the model the server's guidance on one tool only (the DeepTutor patch)
  // puts it on the first tool listed.
  const response = await endpoint()(
    post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: "Bearer alice-token" }),
  );
  const { result } = (await response.json()) as { result: { tools: { name: string }[] } };
  expect(result.tools[0]?.name).toBe("transcribe_video");
  expect(result.tools).toHaveLength(12);
});

describe("what a client keeps from the tool list cannot turn a later release into failures", () => {
  test("no tool lists anything about what is in its answer, only that it is an object", async () => {
    const response = await endpoint()(
      post(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { authorization: "Bearer alice-token" },
      ),
    );
    const { result } = (await response.json()) as {
      result: { tools: { name: string; outputSchema?: Record<string, unknown> }[] };
    };
    expect(result.tools).toHaveLength(12);
    for (const { name, outputSchema = {} } of result.tools) {
      // Each of these is what a client that checks answers against its kept copy (the Python
      // SDK does) would refuse a new field, a new value or a dropped field with.
      expect([name, outputSchema.type]).toEqual([name, "object"]);
      expect([name, outputSchema.additionalProperties === false]).toEqual([name, false]);
      expect([name, Object.keys((outputSchema.properties as object | undefined) ?? {})]).toEqual([
        name,
        [],
      ]);
      expect([name, outputSchema.required ?? []]).toEqual([name, []]);
    }
  });

  test("an answer outside the contract fails where answers are checked; in production it is logged and still given", async () => {
    // A video on a platform the contract has never heard of.
    const over = (checkOutputs: boolean) =>
      mcpEndpoint({
        library: fakeLibrary([fakeVideo("alice", "a1", { platform: "kuaishou" as never })]),
        tokens: fakeTokens({ "alice-token": "alice" }),
        uploadLinks: noUploadLinks,
        pipeline: fakePipeline(),
        publicOrigin: "https://verbatim.example.com",
        defaultWaitSeconds: 0,
        checkOutputs,
      });
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
    try {
      expect((await callTool(over(true), "list_videos", {})).isError).toBe(true);
      logged.length = 0;
      const given = await callTool(over(false), "list_videos", {});
      expect(given.isError).toBeFalsy();
      expect(given.structuredContent).toMatchObject({ videos: [{ video_id: "a1" }] });
    } finally {
      console.error = original;
    }
    // The line names the tool and the field, never what was in it.
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("list_videos answered outside its contract");
    expect(logged[0]).toContain("platform");
    expect(logged[0]).not.toContain("kuaishou");
  });
});

describe("authentication", () => {
  test("no token is 401 with a Bearer challenge", async () => {
    const response = await endpoint()(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toStartWith("Bearer");
  });

  test("an unknown token is 401 with a Bearer challenge", async () => {
    const response = await endpoint()(
      post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: "Bearer nope" }),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toStartWith("Bearer");
  });
});

test("someone else's video id fails exactly like a missing one", async () => {
  const handle = endpoint();
  for (const name of ["get_video_status", "get_video_notes", "get_transcript"] as const) {
    const others = await callTool(handle, name, { video_id: "b1" });
    const missing = await callTool(handle, name, { video_id: "zz" });
    expect(others.isError).toBe(true);
    expect(others.structuredContent).toBeUndefined();
    expect(others.content).toEqual(missing.content);
    expect(others.content[0]?.text).toContain("找不到这个视频");
  }
});

test("a notes draft or thinking being written never reaches MCP clients", async () => {
  const draft = "## 一句话总结\n还没写完的草稿句子";
  const thinking = "模型还在想的思考内容";
  const handle = mcpEndpoint({
    library: fakeLibrary([
      fakeVideo(
        "alice",
        "g1",
        {
          notes: { state: "generating", progress: 40 },
          notesDraft: draft,
          notesThinking: thinking,
        },
        fakeSegments(20),
        notes,
      ),
    ]),
    tokens: fakeTokens({ "alice-token": "alice" }),
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline(),
    publicOrigin: "https://verbatim.example.com",
    defaultWaitSeconds: 0,
  });
  const calls: [McpToolName, Record<string, unknown>][] = [
    ["list_videos", {}],
    ["search_videos", { query: "视频 g1" }],
    ["get_video_status", { video_id: "g1" }],
    ["get_video_notes", { video_id: "g1" }],
  ];
  for (const [name, args] of calls) {
    const result = await callTool(handle, name, args);
    expect(result.isError).toBeFalsy();
    const said = JSON.stringify(result);
    expect({ name, leaked: said.includes("还没写完") || said.includes("还在想") }).toEqual({
      name,
      leaked: false,
    });
  }
});

describe("a person over the request limit", () => {
  /** 120 requests of alice's, so that the next one is over the limit. */
  async function spent(handle: (request: Request) => Promise<Response>) {
    for (let i = 0; i < 120; i++) {
      const response = await handle(
        post(
          {
            jsonrpc: "2.0",
            id: i,
            method: "tools/call",
            params: { name: "list_videos", arguments: {} },
          },
          { authorization: "Bearer alice-token" },
        ),
      );
      expect(response.status).toBe(200);
    }
  }

  test("a tool call is answered as that tool's error, so the client keeps its connection", async () => {
    const handle = endpoint();
    await spent(handle);
    const over = await callTool(handle, "get_video_status", { video_id: "a1" });
    expect(over.isError).toBe(true);
    expect(over.structuredContent).toBeUndefined();
    const text = over.content[0]?.text ?? "";
    expect(text).toStartWith("MCP 请求太频繁：每人每分钟最多 120 次，这次调用没有执行。");
    expect(text).toMatch(
      /这一轮不要再调用 Verbatim 的工具，告诉用户请求太多了，请他 \d+ 秒后再问。$/,
    );
    // Someone else is not held up by it.
    expect((await callTool(handle, "list_videos", {}, "bob-token")).isError).toBeFalsy();
  });

  test("the same over the 2026-07-28 protocol", async () => {
    const handle = endpoint();
    await spent(handle);
    const response = await handle(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer alice-token",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "list_videos",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: {
            name: "list_videos",
            arguments: {},
            _meta: {
              [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
              [CLIENT_INFO_META_KEY]: { name: "test", version: "1" },
              [CLIENT_CAPABILITIES_META_KEY]: {},
            },
          },
        }),
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: RpcResult };
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]?.text).toStartWith("MCP 请求太频繁");
  });

  test("anything else is still refused at the door", async () => {
    const handle = endpoint();
    await spent(handle);
    const listing = await handle(
      post(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { authorization: "Bearer alice-token" },
      ),
    );
    expect(listing.status).toBe(429);
    expect(Number(listing.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

test("each person gets 120 requests a minute, independently", () => {
  let now = 0;
  const allow = createRateLimiter({ limit: 120, windowMs: 60_000, now: () => now });
  for (let i = 0; i < 120; i++) expect(allow("alice").ok).toBe(true);
  expect(allow("alice").ok).toBe(false);
  expect(allow("bob").ok).toBe(true);
  now = 60_000;
  expect(allow("alice").ok).toBe(true);
});
