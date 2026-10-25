import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mcpTools } from "@verbatim/contract";
import { DomainError } from "@verbatim/core";
import {
  claimNextJob,
  finishJob,
  providerSettings,
  recordHeartbeat,
  saveTranscript,
  settleSpeakers,
  user,
  writeGeneratedNotes,
} from "@verbatim/db";
import { testServer } from "../testing";
import { fakeLibrary, fakePipeline, fakeSegments, fakeVideo, noUploadLinks } from "./fake-library";
import { dbPipeline } from "./index";
import { type ToolContext, toolHandlers } from "./tools";

// What a model is handed the moment a transcript is ready, and what it is told about the notes
// and the speakers that may still be on their way.

function fakeCtx(videos: Parameters<typeof fakeLibrary>[0]): ToolContext {
  return {
    library: fakeLibrary(videos),
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline(),
    userId: "alice",
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: 0,
  };
}

const lastLine = (text: string) => text.split("\n").at(-1) ?? "";
const count = (text: string, part: string) => text.split(part).length - 1;

describe("an answer that says read carries the first page", () => {
  test("a short video: the whole transcript, exactly as get_transcript gives it, once", async () => {
    const video = fakeVideo("alice", "v1", {}, fakeSegments(30));
    video.script = [{ state: "transcribing", progress: 90 }, { state: "ready" }];
    const ctx = fakeCtx([video]);

    // Still transcribing: nothing to read yet, and nothing is read.
    const waiting = await toolHandlers.get_video_status(ctx, { video_id: "v1" });
    expect(waiting.structured).toMatchObject({ next: "wait", transcript: null });
    expect(waiting.text).not.toContain("原文（从");

    const status = await toolHandlers.get_video_status(ctx, { video_id: "v1" });
    const page = await toolHandlers.get_transcript(
      ctx,
      mcpTools.get_transcript.input.parse({ video_id: "v1" }),
    );
    expect(status.structured.next).toBe("read");
    expect(count(status.text, page.text)).toBe(1);
    expect(lastLine(status.text)).toContain("上面就是完整原文，直接据此回答");

    // Where the page stands is structured; its words are in the text only.
    const { paragraphs, video_id, title, complete, ...where } = page.structured;
    expect(status.structured.transcript).toEqual(where);
    expect(where).toMatchObject({ has_more: false, next_from_seconds: null });
    const words = paragraphs[0]?.text ?? "missing";
    expect(count(status.text, words)).toBe(1);
    expect(JSON.stringify(status.structured)).not.toContain(words);
    expect(mcpTools.get_video_status.output.safeParse(status.structured).success).toBe(true);

    // The same from transcribe_video, for a link that is already in the library.
    const pasted = await toolHandlers.transcribe_video(ctx, { url: video.detail.sourceUrl ?? "" });
    expect(pasted.structured).toMatchObject({ next: "read", reused: true, transcript: where });
    expect(count(pasted.text, page.text)).toBe(1);
  });

  test("a long video: one page under get_transcript's budget, and the next step continues from where it stops", async () => {
    const server = testServer();
    try {
      server.db.insert(user).values({ id: "alice", name: "alice", email: "a@example.test" }).run();
      const { video } = await server.library.importFromExtension("alice", {
        kind: "subtitles",
        pageUrl: "https://www.bilibili.com/video/BV1ab411c7d9",
        title: "两小时的讲座",
        language: "zh",
        durationMs: 7_200_000,
        segments: Array.from({ length: 1500 }, (_, i) => ({
          startMs: i * 4_800,
          endMs: i * 4_800 + 4_500,
          text: `第 ${i} 句，讲学习方法和时间安排上的具体做法。`,
        })),
      });
      const ctx: ToolContext = {
        library: server.library,
        uploadLinks: server.uploadLinks.owner,
        pipeline: dbPipeline(server.db),
        userId: "alice",
        publicOrigin: "https://v.example.test",
        defaultWaitSeconds: 0,
      };
      const status = await toolHandlers.get_video_status(ctx, { video_id: video.id });
      const first = await toolHandlers.get_transcript(
        ctx,
        mcpTools.get_transcript.input.parse({ video_id: video.id }),
      );
      expect(count(status.text, first.text)).toBe(1);
      const where = status.structured.transcript;
      expect(where).toMatchObject({
        has_more: true,
        next_from_seconds: first.structured.next_from_seconds,
        transcript_revision: 1,
        returned_range: first.structured.returned_range,
      });

      // The next step names the call that continues, and following it neither skips nor repeats.
      const step = lastLine(status.text);
      const end = first.structured.returned_range?.to_seconds ?? 0;
      const minutes = String(Math.floor(end / 60)).padStart(2, "0");
      const seconds = String(Math.floor(end % 60)).padStart(2, "0");
      expect(step).toContain(`只是原文的第一页（到 ${minutes}:${seconds}，全长 2:00:00）`);
      expect(step).toContain(`from_seconds=${where?.next_from_seconds}，expected_revision=1`);
      expect(step).not.toContain("上面就是完整原文");
      const second = await toolHandlers.get_transcript(
        ctx,
        mcpTools.get_transcript.input.parse({
          video_id: video.id,
          from_seconds: where?.next_from_seconds,
          expected_revision: where?.transcript_revision,
        }),
      );
      const lastOfFirst = first.structured.paragraphs.at(-1)?.text ?? "";
      const lastSentence = Number(/第 (\d+) 句[^第]*$/.exec(lastOfFirst)?.[1]);
      expect(second.structured.paragraphs[0]?.text).toStartWith(`第 ${lastSentence + 1} 句`);
    } finally {
      server.cleanup();
    }
  });

  test("a transcript that cannot be read just then still answers read, and points to get_transcript", async () => {
    // No words at all, and a transcript that changes under the read (speakers arriving).
    const empty = fakeCtx([fakeVideo("alice", "v1", {}, [])]);
    const moving = fakeCtx([fakeVideo("alice", "v1", {}, fakeSegments(30))]);
    moving.library.transcript = async () => {
      throw new DomainError("conflict");
    };
    for (const ctx of [empty, moving]) {
      const status = await toolHandlers.get_video_status(ctx, { video_id: "v1" });
      expect(status.structured).toMatchObject({ next: "read", transcript: null });
      expect(lastLine(status.text)).toContain("用 get_transcript 读原文（video_id: `v1`）");
      expect(status.text).not.toContain("原文（从");
    }
    // Anything else that goes wrong reading is not swallowed.
    const broken = fakeCtx([fakeVideo("alice", "v1", {}, fakeSegments(30))]);
    broken.library.transcript = async () => {
      throw new Error("disk gone");
    };
    await expect(toolHandlers.get_video_status(broken, { video_id: "v1" })).rejects.toThrow(
      "disk gone",
    );
  });
});

describe("what is said about notes and speakers that are still on their way", () => {
  let server: ReturnType<typeof testServer>;
  let ctx: ToolContext;
  beforeEach(() => {
    server = testServer();
    server.db.insert(user).values({ id: "alice", name: "alice", email: "a@example.test" }).run();
    recordHeartbeat(server.db, "w");
    ctx = {
      library: server.library,
      uploadLinks: server.uploadLinks.owner,
      pipeline: dbPipeline(server.db),
      userId: "alice",
      publicOrigin: "https://v.example.test",
      defaultWaitSeconds: 0,
    };
  });
  afterEach(() => server.cleanup());

  function withLlm() {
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
  }

  /** A transcribed video; with an LLM configured its notes are queued the moment it is stored. */
  async function transcribed() {
    const { video } = await server.library.importFromExtension("alice", {
      kind: "subtitles",
      pageUrl: "https://www.bilibili.com/video/BV1ab411c7d9",
      title: "十二分钟的访谈",
      language: "zh",
      segments: [
        { startMs: 0, endMs: 4000, text: "大家好，今天请到了一位北大的同学。" },
        { startMs: 4000, endMs: 9000, text: "我小学的时候主要就是奥数、英语。" },
      ],
    });
    return video.id;
  }

  /** What each reading tool says about the notes: the read answer, the context, and the notes tool. */
  async function said(id: string) {
    const status = await toolHandlers.get_video_status(ctx, { video_id: id });
    const context = await toolHandlers.get_video_context(
      ctx,
      mcpTools.get_video_context.input.parse({ video_id: id }),
    );
    const notes = await toolHandlers.get_video_notes(ctx, { video_id: id }).then(
      (result) => ({ failed: false, text: result.text }),
      (error: Error) => ({ failed: true, text: error.message }),
    );
    return {
      status: status.text.split("\n").find((line) => line.startsWith("- 笔记：")) ?? "",
      actions: context.structured.next_actions.join("\n"),
      context: context.text,
      notes,
    };
  }

  test("notes being written are neither waited for nor asked for again", async () => {
    withLlm();
    const id = await transcribed();
    for (const stage of ["queued", "generating"]) {
      if (stage === "generating") claimNextJob(server.db, "w", 90_000);
      const now = await said(id);
      for (const text of [now.status, now.actions, now.notes.text]) {
        expect({ stage, text }).toEqual({
          stage,
          text: expect.stringContaining("正在生成，不用等"),
        });
        expect(text).toContain("不要调用 generate_video_notes");
        expect(text).not.toContain("用户要求");
      }
      expect(now.context).toContain("## 下一步");
      expect(now.notes.failed).toBe(true);
    }
    // generate_video_notes itself says it did not start a second job.
    const again = await toolHandlers.generate_video_notes(ctx, { video_id: id });
    expect(again.structured.reused).toBe(true);
    expect(again.text).toContain("笔记已经在生成");
    expect(again.text).toContain("get_video_notes");
    expect(again.text).not.toContain("get_video_status");
  });

  test("no LLM, notes never made, notes that failed and notes that exist are each said as they are", async () => {
    const id = await transcribed();
    const unconfigured = await said(id);
    for (const text of [unconfigured.status, unconfigured.actions, unconfigured.notes.text]) {
      expect(text).toContain("没有配置写笔记的模型，不会生成笔记");
      expect(text).not.toContain("generate_video_notes");
    }

    // An LLM configured after the transcript: nothing was queued, so asking is the way.
    withLlm();
    const none = await said(id);
    for (const text of [none.status, none.actions, none.notes.text]) {
      expect(text).toContain("还没有；直接用原文，用户要求时才调用 generate_video_notes");
    }

    await toolHandlers.generate_video_notes(ctx, { video_id: id });
    const job = claimNextJob(server.db, "w", 90_000);
    finishJob(server.db, job?.id ?? "", "w", {
      state: "failed",
      code: "llm_quota_exceeded",
      detail: null,
    });
    // Out of credit: nothing comes of asking again until the person puts it right, and where.
    const failed = await said(id);
    for (const text of [failed.status, failed.actions, failed.notes.text]) {
      expect(text).toContain("生成失败：写笔记的模型的余额或免费额度不够了");
      expect(text).toContain(
        "现在重试还会失败：要先在 Verbatim 设置里把写笔记的模型配好（Key 有效、额度够）：https://v.example.test/settings，配好之后用户要求时再调用 generate_video_notes",
      );
      expect(text).not.toContain("再试一次可能成功");
    }

    // A failure of the model's own: another try may work.
    await toolHandlers.generate_video_notes(ctx, { video_id: id });
    const second = claimNextJob(server.db, "w", 90_000);
    finishJob(server.db, second?.id ?? "", "w", {
      state: "failed",
      code: "llm_failed",
      detail: null,
    });
    const flaky = await said(id);
    for (const text of [flaky.status, flaky.actions, flaky.notes.text]) {
      expect(text).toContain(
        "这类失败再试一次可能成功，用户要求时才调用 generate_video_notes 重试",
      );
      expect(text).not.toContain("设置");
    }

    writeGeneratedNotes(
      server.db,
      {
        videoId: id,
        markdown: "# 访谈\n\n## 开场 [00:00 ~ 00:09]\n内容",
        model: "m",
        transcriptRevision: 1,
        requestedAt: 0,
      },
      Date.now() + 1000,
    );
    const ready = await said(id);
    expect(ready.status).toContain("已生成，可用 get_video_notes 读");
    expect(ready.notes.failed).toBe(false);
    expect(ready.actions).not.toContain("笔记：");

    // A new version on its way: the old one is shown, and said to be the old one.
    await toolHandlers.generate_video_notes(ctx, { video_id: id });
    const rewriting = await said(id);
    expect(rewriting.actions).toContain("新版笔记正在生成，下面是上一版");
    expect(rewriting.notes.text).toContain("新版笔记正在生成，下面是上一版");
  });

  test("a video whose transcription failed is not offered notes", async () => {
    withLlm();
    const submitted = await toolHandlers.transcribe_video(ctx, {
      url: "https://www.bilibili.com/video/BV1ab411c7d1",
    });
    const job = claimNextJob(server.db, "w", 90_000);
    finishJob(server.db, job?.id ?? "", "w", { state: "failed", code: "asr_failed", detail: null });
    const context = await toolHandlers.get_video_context(
      ctx,
      mcpTools.get_video_context.input.parse({ video_id: submitted.structured.video.video_id }),
    );
    expect(context.structured.next_actions.join("\n")).not.toContain("笔记");
  });

  test("speakers still being told apart are announced once, with what it means for the version", async () => {
    const id = await transcribed();
    const text = {
      origin: "asr" as const,
      engine: "dashscope/x",
      language: "zh",
      segments: [{ startMs: 0, endMs: 4000, text: "大家好，今天请到了一位北大的同学。" }],
    };
    saveTranscript(server.db, id, { ...text, speakersPending: true });
    const pending = "说话人还在区分，一两分钟内补上，届时转录版本会变";
    const read = async () => {
      const status = await toolHandlers.get_video_status(ctx, { video_id: id });
      const page = await toolHandlers.get_transcript(
        ctx,
        mcpTools.get_transcript.input.parse({ video_id: id }),
      );
      const context = await toolHandlers.get_video_context(
        ctx,
        mcpTools.get_video_context.input.parse({ video_id: id }),
      );
      return {
        inStatus: count(status.text, pending),
        inPage: count(page.text, pending),
        inContext: count(context.text, "说话人还在区分"),
        flags: [
          status.structured.transcript?.speakers_pending,
          page.structured.speakers_pending,
          context.structured.transcript_info?.speakers_pending,
        ],
        revision: status.structured.transcript?.transcript_revision,
        plain: count(page.text, "没有标注说话人"),
      };
    };
    expect(await read()).toEqual({
      inStatus: 1,
      inPage: 1,
      inContext: 1,
      flags: [true, true, true],
      revision: 2,
      plain: 0,
    });

    // Settled with one voice: the same revision, and nothing more to announce.
    settleSpeakers(server.db, id, 2);
    expect(await read()).toEqual({
      inStatus: 0,
      inPage: 0,
      inContext: 0,
      flags: [false, false, false],
      revision: 2,
      plain: 1,
    });
  });
});
