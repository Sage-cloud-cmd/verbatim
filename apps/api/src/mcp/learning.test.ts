import { afterEach, beforeEach, expect, test } from "bun:test";
import { mcpTools } from "@verbatim/contract";
import {
  insertVideo,
  jobs,
  providerSettings,
  saveTranscript,
  user,
  writeGeneratedNotes,
} from "@verbatim/db";
import { testServer } from "../testing";
import { fakeTokens } from "./fake-library";
import { dbPipeline, mcpEndpoint } from "./index";
import { transcriptPage } from "./transcript-page";

let server: ReturnType<typeof testServer>;
let handle: ReturnType<typeof mcpEndpoint>;
beforeEach(() => {
  server = testServer();
  for (const id of ["alice", "bob"])
    server.db
      .insert(user)
      .values({ id, name: id, email: `${id}@example.test` })
      .run();
  handle = mcpEndpoint({
    library: server.library,
    tokens: fakeTokens({ a: "alice", b: "bob" }),
    uploadLinks: server.uploadLinks.owner,
    pipeline: dbPipeline(server.db),
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: 0,
  });
});
afterEach(() => server.cleanup());

async function add(owner = "alice", suffix = "1") {
  const { video } = await server.library.importFromExtension(owner, {
    kind: "subtitles",
    pageUrl: `https://www.bilibili.com/video/BV1ab411c7d${suffix}`,
    title: "访谈 #教育",
    language: "zh",
    segments: [
      { startMs: 0, endMs: 1000, text: "开场介绍", speaker: 0 },
      { startMs: 10000, endMs: 12000, text: "学习焦虑要具体分析", speaker: 1 },
      { startMs: 20000, endMs: 22000, text: "接下来谈方法", speaker: 0 },
    ],
  });
  return video.id;
}

// RPC boundary: optional result allows an unavailable tool to fail the expectation, not the helper.
async function call(name: string, args: Record<string, unknown>, token = "a") {
  const response = await handle(
    new Request("https://v.example.test/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const body = (await response.json()) as {
    result?: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: { text: string }[];
    };
  };
  return body.result;
}

test("MCP lists only matching ready videos with completion dates and totals", async () => {
  const own = await add();
  await add("bob", "2");
  const ready = await call("list_videos", {
    platform: "bilibili",
    transcript_state: "ready",
    category: "#教育",
    sort: "recent_transcript",
  });
  const empty = await call("list_videos", { platform: "youtube" });
  const data = ready?.structuredContent;
  expect({
    total: data?.total,
    ids: (data?.videos as { video_id: string }[] | undefined)?.map((v) => v.video_id),
    completed:
      (data?.videos as { transcribed_at: unknown }[] | undefined)?.[0]?.transcribed_at != null,
    empty: empty?.structuredContent?.total,
  }).toEqual({ total: 1, ids: [own], completed: true, empty: 0 });
});

test("MCP scoped search gives timestamped surrounding original voices and paging", async () => {
  const own = await add();
  await add("alice", "2");
  const result = await call("search_videos", {
    query: "学习焦虑",
    video_id: own,
    context_seconds: 15,
    limit: 1,
  });
  const data = result?.structuredContent;
  const hit = (
    data?.hits as
      | {
          video_id: string;
          match: string;
          context: { text: string; speaker?: number; link: string | null }[];
          transcript_revision: number;
          context_truncated: boolean;
        }[]
      | undefined
  )?.[0];
  expect({
    id: hit?.video_id,
    match: hit?.match,
    texts: hit?.context?.map((p) => p.text),
    voices: hit?.context?.map((p) => p.speaker),
    link: hit?.context?.[1]?.link?.includes("t=10"),
    revision: hit?.transcript_revision,
    truncated: hit?.context_truncated,
    total: data?.total,
    next: data?.next_cursor,
    rangeVisible: result?.content[0]?.text.includes("原文范围：00:00–00:22"),
  }).toEqual({
    id: own,
    match: "transcript",
    texts: ["开场介绍", "学习焦虑要具体分析", "接下来谈方法"],
    voices: [0, 1, 0],
    link: true,
    revision: 1,
    truncated: false,
    total: 1,
    next: null,
    rangeVisible: true,
  });
});

test("search and the time outline write moments as the transcript does, a match at its own moment", async () => {
  const { video } = await server.library.importFromExtension("alice", {
    kind: "subtitles",
    pageUrl: "https://www.bilibili.com/video/BV1ab411c7d1",
    title: "访谈",
    language: "zh",
    segments: [
      { startMs: 0, endMs: 4000, text: "今天先聊开场。" },
      { startMs: 4000, endMs: 9000, text: "然后说说作息。" },
      { startMs: 1_234_000, endMs: 1_238_000, text: "学习焦虑要具体分析。" },
      { startMs: 1_238_000, endMs: 1_242_000, text: "不能一概而论。" },
      { startMs: 1_242_000, endMs: 1_246_000, text: "再说一次学习焦虑。" },
    ],
  });
  writeGeneratedNotes(server.db, {
    videoId: video.id,
    markdown: "# 访谈\n\n## 开场 [00:00 ~ 00:09]\n内容\n## 焦虑 [20:34 ~ 20:46]\n内容",
    model: "m",
    transcriptRevision: 1,
    requestedAt: 0,
  });
  const page = "https://www.bilibili.com/video/BV1ab411c7d1";
  const found = await call("search_videos", { query: "学习焦虑", video_id: video.id });
  const text = found?.content[0]?.text ?? "";
  // Both matches sit in one paragraph that starts at 20:34; the second is quoted at 20:42.
  expect(text).toContain(
    `命中 2 处（转录版本 1）：\n- [20:34](${page}?t=1234) 学习焦虑要具体分析。\n- [20:42](${page}?t=1242) 再说一次学习焦虑。`,
  );
  expect(text).toContain("原文范围：20:34–20:46（本次实际返回）");
  expect(text).toContain(
    `[20:34](${page}?t=1234) 学习焦虑要具体分析。不能一概而论。再说一次学习焦虑。`,
  );
  // No time is written as a bare number of seconds any more.
  expect(text).not.toMatch(/\d(?:\.\d+)?s[\]–）,]/);

  const context = await call("get_video_context", { video_id: video.id });
  const outline = context?.content[0]?.text ?? "";
  expect(outline).toContain(`- [00:00 ~ 00:09](${page}?t=0) 开场`);
  expect(outline).toContain(`- [20:34 ~ 20:46](${page}?t=1234) 焦虑`);
  expect(outline).not.toMatch(/\d(?:\.\d+)?s[\]–）,]/);
});

test("reading gaps and positions after the end never repeats an earlier paragraph", () => {
  const paragraphs = [
    { firstIndex: 0, startMs: 0, endMs: 1000, text: "first" },
    { firstIndex: 1, startMs: 10000, endMs: 11000, text: "last" },
  ];
  const results = [5000, 12000].map((fromMs) =>
    transcriptPage({
      paragraphs,
      fromMs,
      maxChars: 1000,
      usedChars: 0,
      render: (p) => p.text,
    }).paragraphs.map((p) => p.text),
  );
  expect(results).toEqual([["last"], []]);
});

test("MCP transcript reports coverage and rejects changed revisions", async () => {
  const id = await add();
  const original = await call("get_transcript", {
    video_id: id,
    to_seconds: 15,
    expected_revision: 1,
  });
  const empty = await call("get_transcript", { video_id: id, from_seconds: 30 });
  saveTranscript(server.db, id, {
    origin: "platform_subtitles",
    engine: null,
    language: "zh",
    segments: [{ startMs: 0, endMs: 1000, text: "新版" }],
  });
  const changed = await call("get_transcript", { video_id: id, expected_revision: 1 });
  expect({
    revision: original?.structuredContent?.transcript_revision,
    complete: original?.structuredContent?.complete,
    range: original?.structuredContent?.returned_range,
    origin: original?.structuredContent?.origin,
    empty: empty?.structuredContent?.paragraphs,
    changed: changed?.isError,
    actionable: changed?.content[0]?.text.includes("expected_revision"),
  }).toEqual({
    revision: 1,
    complete: true,
    range: { from_seconds: 0, to_seconds: 12 },
    origin: "platform_subtitles",
    empty: [],
    changed: true,
    actionable: true,
  });
});

test("video context gives only real chapter ranges and bounded stale notes", async () => {
  const id = await add();
  writeGeneratedNotes(server.db, {
    videoId: id,
    markdown:
      "# 访谈\n\n## 开场 [00:00 ~ 00:10]\n" +
      "内容。".repeat(1000) +
      "\n## 方法 [00:10 ~ 00:22]\n原文",
    model: "m",
    transcriptRevision: 1,
    requestedAt: 0,
  });
  saveTranscript(server.db, id, {
    origin: "platform_subtitles",
    engine: null,
    language: "zh",
    segments: [{ startMs: 0, endMs: 1000, text: "新版" }],
  });
  const result = await call("get_video_context", { video_id: id, max_chars: 1000 });
  const data = result?.structuredContent;
  const note = data?.notes as { markdown: string; stale: boolean; truncated: boolean } | undefined;
  expect({
    valid: mcpTools.get_video_context?.output.safeParse(data).success,
    origin: (data?.transcript_info as { origin: string } | undefined)?.origin,
    revision: (data?.transcript_info as { revision: number } | undefined)?.revision,
    stale: note?.stale,
    truncated: note?.truncated,
    bounded: (note?.markdown.length ?? Infinity) <= 1000,
    ranges: (data?.chapters as { start_seconds: number; end_seconds: number }[] | undefined)?.map(
      (c) => [c.start_seconds, c.end_seconds],
    ),
  }).toEqual({
    valid: true,
    origin: "platform_subtitles",
    revision: 2,
    stale: true,
    truncated: true,
    bounded: true,
    ranges: [
      [0, 10],
      [10, 22],
    ],
  });
});

test("recovery tools preserve ownership and reuse active tasks", async () => {
  const id = await add();
  server.db
    .insert(providerSettings)
    .values({
      userId: "alice",
      slot: "llm",
      provider: "siliconflow",
      model: "m",
      apiKeyCipher: "unused",
      keyHint: "",
      updatedAt: new Date(),
    })
    .run();
  const generated = await call("generate_video_notes", { video_id: id });
  await call("generate_video_notes", { video_id: id });
  const retry = await call("retry_transcription", { video_id: id });
  await call("retry_transcription", { video_id: id });
  const foreign = await call("get_video_context", { video_id: id }, "b");
  const missing = await call("get_video_context", { video_id: "missing" }, "b");
  const rows = server.db.select().from(jobs).all();
  expect({
    notes: generated?.isError ?? false,
    retry: retry?.isError ?? false,
    counts: [
      rows.filter((j) => j.kind === "notes").length,
      rows.filter((j) => j.kind === "transcribe").length,
    ],
    isolated: foreign?.isError === true && JSON.stringify(foreign) === JSON.stringify(missing),
  }).toEqual({ notes: false, retry: false, counts: [1, 1], isolated: true });
});

test("broken internal transcript continuation is a failure instead of a false end", async () => {
  const id = await add();
  const original = server.library.transcript.bind(server.library);
  server.library.transcript = async (...args) => ({
    ...(await original(...args)),
    nextCursor: "0",
  });
  const result = await call("get_transcript", { video_id: id });
  expect({
    failed: result?.isError,
    claimedEnd: result?.content[0]?.text.includes("已到结尾"),
  }).toEqual({ failed: true, claimedEnd: false });
});

test("simultaneous retry requests both report the one active task", async () => {
  const id = await add();
  const results = await Promise.all([
    call("retry_transcription", { video_id: id }),
    call("retry_transcription", { video_id: id }),
  ]);
  expect({
    failures: results.map((r) => r?.isError ?? false),
    tasks: server.db
      .select()
      .from(jobs)
      .all()
      .filter((j) => j.kind === "transcribe").length,
  }).toEqual({ failures: [false, false], tasks: 1 });
});

test("missing notes yield useful context and a configured-service recovery path", async () => {
  const id = await add();
  const context = await call("get_video_context", { video_id: id });
  const generated = await call("generate_video_notes", { video_id: id });
  const actions = context?.structuredContent?.next_actions as string[] | undefined;
  expect({
    notes: context?.structuredContent?.notes,
    chapters: context?.structuredContent?.chapters,
    next: actions?.some((a) => a.includes("写笔记的模型")),
    failed: generated?.isError,
    settings: generated?.content[0]?.text.includes(
      "设置里配好写笔记的模型：https://v.example.test/settings",
    ),
    jobs: server.db.select().from(jobs).all().length,
  }).toEqual({ notes: null, chapters: [], next: true, failed: true, settings: true, jobs: 0 });
});

test("overlapping search context is merged and over-budget original is explicitly truncated", async () => {
  const id = await add();
  saveTranscript(server.db, id, {
    origin: "asr",
    engine: "test",
    language: "zh",
    segments: [
      { startMs: 0, endMs: 1000, text: "关键词先说", speaker: 0 },
      { startMs: 1000, endMs: 2000, text: "关键词再说", speaker: 1 },
      { startMs: 2000, endMs: 3000, text: "长内容".repeat(5000), speaker: 0 },
    ],
  });
  const result = await call("search_videos", {
    query: "关键词",
    video_id: id,
    context_seconds: 15,
  });
  const hits = result?.structuredContent?.hits as
    | { matched_seconds: number[]; context_truncated: boolean; context: { text: string }[] }[]
    | undefined;
  expect({
    count: hits?.length,
    matches: hits?.[0]?.matched_seconds,
    truncated: hits?.[0]?.context_truncated,
    originals: hits?.[0]?.context.map((p) => p.text),
    total: result?.structuredContent?.total,
  }).toEqual({
    count: 1,
    matches: [0, 1],
    truncated: true,
    originals: ["关键词先说", "关键词再说"],
    total: 2,
  });
});

test("legal long search and full filter cursors can traverse through the actual RPC schema", async () => {
  const owner = "人".repeat(64);
  server.db.insert(user).values({ id: owner, name: owner, email: "long@example.test" }).run();
  const first = await add(owner, "1");
  await add(owner, "2");
  const phrase = "学".repeat(200);
  await server.library.rename(owner, first, phrase);
  handle = mcpEndpoint({
    library: server.library,
    tokens: fakeTokens({ a: owner }),
    uploadLinks: server.uploadLinks.owner,
    pipeline: dbPipeline(server.db),
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: 0,
  });
  const filtered = {
    limit: 1,
    platform: "bilibili",
    transcript_state: "ready",
    sort: "recent_transcript",
    category: "#教育",
  };
  // Rename removed the first video's tag; use the full-filter query over two tagged videos.
  await add(owner, "3");
  const wideId = "视频".repeat(32);
  insertVideo(server.db, {
    id: wideId,
    userId: owner,
    title: "访谈 #教育",
    platform: "bilibili",
    sourceKey: "wide-id",
    createdAt: new Date(2_000_000_000_000),
    updatedAt: new Date(2_000_000_000_000),
  });
  saveTranscript(
    server.db,
    wideId,
    {
      origin: "asr",
      engine: "test",
      language: "zh",
      segments: [{ startMs: 0, endMs: 1000, text: "宽字符 id" }],
    },
    2_000_000_000_000,
  );
  const list = await call("list_videos", filtered);
  const listNext = await call("list_videos", {
    ...filtered,
    cursor: list?.structuredContent?.next_cursor,
  });
  saveTranscript(server.db, first, {
    origin: "asr",
    engine: "test",
    language: "zh",
    segments: [{ startMs: 0, endMs: 1000, text: phrase }],
  });
  const search = await call("search_videos", { query: phrase, video_id: first, limit: 1 });
  const searchNext = await call("search_videos", {
    query: phrase,
    video_id: first,
    limit: 1,
    cursor: search?.structuredContent?.next_cursor,
  });
  expect({
    list: list?.isError ?? false,
    listNext: listNext?.isError ?? false,
    listPage: (listNext?.structuredContent?.videos as unknown[] | undefined)?.length,
    search: search?.isError ?? false,
    searchNext: searchNext?.isError ?? false,
    match: (searchNext?.structuredContent?.hits as { match: string }[] | undefined)?.[0]?.match,
  }).toEqual({
    list: false,
    listNext: false,
    listPage: 1,
    search: false,
    searchNext: false,
    match: "title",
  });
});

test("search never labels old matches as evidence from a newly saved transcript", async () => {
  const id = await add();
  const search = server.library.search.bind(server.library);
  server.library.search = async (...args) => {
    const result = await search(...args);
    saveTranscript(server.db, id, {
      origin: "asr",
      engine: "test",
      language: "zh",
      segments: [{ startMs: 10000, endMs: 12000, text: "新版原文讨论完全不同的话题" }],
    });
    return result;
  };
  const result = await call("search_videos", { query: "学习焦虑", video_id: id });
  expect({
    failed: result?.isError,
    actionable: result?.content[0]?.text.includes("版本"),
    mixed: result?.structuredContent !== undefined,
  }).toEqual({ failed: true, actionable: true, mixed: false });
});
