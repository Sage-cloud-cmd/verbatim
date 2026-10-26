import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mcpTools, type VideoDetail } from "@verbatim/contract";
import {
  claimNextJob,
  finishJob,
  providerSettings,
  recordHeartbeat,
  saveTranscript,
  user,
} from "@verbatim/db";
import { testServer } from "../testing";
import { fakeLibrary, fakePipeline, fakeSegments, fakeVideo, noUploadLinks } from "./fake-library";
import { dbPipeline } from "./index";
import { type ToolContext, toolHandlers } from "./tools";

// What a model is told about how a transcript came to be, and about an attempt to make it again
// that did not finish: the earlier transcript is still there to read, but the person asked for a
// new one and did not get it.

const lastLine = (text: string) => text.split("\n").at(-1) ?? "";

describe("a transcription asked for again that did not finish", () => {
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
      defaultWaitSeconds: 25,
      clock: {
        now: () => 0,
        async sleep() {},
      },
    };
  });
  afterEach(() => server.cleanup());

  /** A transcribed video sent to be transcribed again, whose new attempt then fails. */
  async function retriedAndFailed(code: "asr_quota_exceeded" | "asr_failed", detail: string) {
    const { video } = await server.library.importFromExtension("alice", {
      kind: "subtitles",
      pageUrl: "https://www.bilibili.com/video/BV1ab411c7d9",
      title: "北大学霸访谈",
      language: "zh",
      segments: [
        { startMs: 0, endMs: 4000, text: "大家好，今天请到了一位北大的同学。" },
        { startMs: 4000, endMs: 9000, text: "我小学的时候主要就是奥数、英语。" },
      ],
    });
    await toolHandlers.retry_transcription(ctx, { video_id: video.id });
    const job = claimNextJob(server.db, "w", 90_000);
    finishJob(server.db, job?.id ?? "", "w", { state: "failed", code, detail });
    return video.id;
  }

  test("waiting on it reports the failure, why and the fix, and reads the earlier transcript: never 「转好了」", async () => {
    const id = await retriedAndFailed("asr_quota_exceeded", "百炼欠费");
    const said: string[] = [];
    const status = await toolHandlers.get_video_status(
      ctx,
      { video_id: id },
      { progress: async ({ message }) => void said.push(message) },
    );
    expect(status.structured.next).toBe("read");
    expect(status.structured.video.transcript).toMatchObject({
      state: "ready",
      retryFailed: { code: "asr_quota_exceeded" },
    });
    expect(said.at(-1)).toBe("重新转录没有成功（之前的原文还在）");
    const text = status.text;
    expect(text).not.toContain("转录已完成");
    expect(text).not.toContain("转好了");
    expect(text).toContain(
      "- 转录：有之前的原文；最近一次重新转录没有成功：语音识别的余额或免费额度不够了",
    );
    // The earlier transcript is in the answer, said to be the earlier one.
    expect(text).toContain("我小学的时候主要就是奥数、英语。");
    expect(text).toContain(
      "最近一次重新转录没有成功：语音识别的余额或免费额度不够了（asr_quota_exceeded）：百炼欠费；下面是之前那份原文，没有被改动。",
    );
    expect(lastLine(text)).toBe(
      "下一步：先告诉用户，最近一次重新转录没有成功（语音识别的余额或免费额度不够了（asr_quota_exceeded）：百炼欠费）；要先在 Verbatim 设置里把语音识别服务配好（Key 有效、额度够）：https://v.example.test/settings，配好之后用户要求时再调用 retry_transcription；之前那份原文还在，没有被改动，就是上面这份完整原文，据此回答用户的问题。",
    );
    expect(mcpTools.get_video_status.output.safeParse(status.structured).success).toBe(true);
  });

  test("pasting its link again says the same, and so do the reading tools", async () => {
    const id = await retriedAndFailed("asr_failed", "识别服务一时出错");
    const pasted = await toolHandlers.transcribe_video(ctx, {
      url: "https://www.bilibili.com/video/BV1ab411c7d9",
    });
    expect(pasted.structured).toMatchObject({ next: "read", reused: true, resubmitted: false });
    expect(pasted.text).not.toContain("转好了");
    expect(lastLine(pasted.text)).toStartWith(
      "下一步：先告诉用户，最近一次重新转录没有成功（语音识别失败（asr_failed）：识别服务一时出错）；这类失败再试一次可能成功，用户要求时才调用 retry_transcription；之前那份原文还在",
    );

    const page = await toolHandlers.get_transcript(
      ctx,
      mcpTools.get_transcript.input.parse({ video_id: id }),
    );
    expect(page.text).toContain(
      "最近一次重新转录没有成功：语音识别失败（asr_failed）：识别服务一时出错；下面是之前那份原文，没有被改动。",
    );

    const context = await toolHandlers.get_video_context(
      ctx,
      mcpTools.get_video_context.input.parse({ video_id: id }),
    );
    expect(context.structured.next_actions[0]).toBe(
      "最近一次重新转录没有成功（语音识别失败（asr_failed）：识别服务一时出错）；这类失败再试一次可能成功，用户要求时才调用 retry_transcription；之前那份原文还在，照常读。",
    );

    const listed = await toolHandlers.list_videos(ctx, mcpTools.list_videos.input.parse({}));
    expect(listed.text).toContain("有之前的原文；最近一次重新转录没有成功：语音识别失败");
  });
});

describe("how a transcript was made", () => {
  function reading(info: Partial<NonNullable<VideoDetail["transcriptInfo"]>>) {
    const ctx: ToolContext = {
      library: fakeLibrary([
        fakeVideo(
          "alice",
          "v1",
          {
            durationMs: 3_600_000,
            transcriptInfo: {
              origin: "asr",
              engine: "siliconflow/x",
              segmentCount: 30,
              revision: 2,
              ...info,
            },
          },
          fakeSegments(30),
        ),
      ]),
      uploadLinks: noUploadLinks,
      pipeline: fakePipeline(),
      userId: "alice",
      publicOrigin: "https://v.example.test",
      defaultWaitSeconds: 0,
    };
    return {
      page: () =>
        toolHandlers.get_transcript(ctx, mcpTools.get_transcript.input.parse({ video_id: "v1" })),
      context: () =>
        toolHandlers.get_video_context(
          ctx,
          mcpTools.get_video_context.input.parse({ video_id: "v1" }),
        ),
    };
  }
  const minutes = (from: number, to: number) => ({ startMs: from * 60_000, endMs: to * 60_000 });

  test("the backup recognizer, the minutes with no text, and the voices that were not told apart are said on every page and in the context", async () => {
    const made = reading({
      backupBecause: "主识别欠费",
      gaps: [minutes(12, 13.5), { startMs: 2_710_000, endMs: 2_760_000 }],
      speakersMissing: "音频超过 2 小时，没有区分",
    });
    const page = (await made.page()).text;
    expect(page).toContain("这次全部是兜底那家转的（先用的那家没转成）：主识别欠费。");
    expect(page).toContain(
      "这几段没识别出来：12:00–13:30、45:10–46:00，原文里没有这些时间的内容，不要当成没讲话。",
    );
    expect(page).toContain("语音识别原文：没有分出说话人（音频超过 2 小时，没有区分）");
    expect(page).not.toContain("没有标注说话人");
    const context = (await made.context()).text;
    expect(context).toContain("这次全部是兜底那家转的（先用的那家没转成）：主识别欠费。");
    expect(context).toContain("这几段没识别出来：12:00–13:30、45:10–46:00");
    expect(context).toContain("没有分出说话人：音频超过 2 小时，没有区分。");
  });

  test("a backup that took over some stretches only is said to have been used there, not to have made them", async () => {
    // Where it took over it may have recognised nothing either, as its reason then says.
    const page = (
      await reading({
        engine: "dashscope/qwen-audio-3.1-asr-flash + siliconflow/Qwen/Qwen3-ASR-1.7B",
        backupBecause: "02:05–04:00（百炼响应超时，兜底那家也没听出文字）",
      }).page()
    ).text;
    expect(page).toContain(
      "有几段先用的那家没转成，由兜底那家补上：02:05–04:00（百炼响应超时，兜底那家也没听出文字）。",
    );
    expect(page).not.toContain("这次是备用服务识别的");
    expect(page).not.toContain("由备用服务识别：");
  });

  test("many missing stretches: the first ten, and how many in all", async () => {
    const gaps = Array.from({ length: 12 }, (_, i) => minutes(i * 2, i * 2 + 1));
    const page = (await reading({ gaps }).page()).text;
    expect(page).toContain("18:00–19:00等共 12 段");
    expect(page).not.toContain("20:00–21:00");
  });

  test("a ready transcript with missing minutes is never handed over as the complete text", async () => {
    const server = testServer();
    try {
      server.db.insert(user).values({ id: "alice", name: "alice", email: "a@example.test" }).run();
      const { video } = await server.library.importFromExtension("alice", {
        kind: "subtitles",
        pageUrl: "https://www.bilibili.com/video/BV1ab411c7d9",
        title: "访谈",
        language: "zh",
        segments: [{ startMs: 0, endMs: 4000, text: "开场。" }],
      });
      saveTranscript(server.db, video.id, {
        origin: "asr",
        engine: "dashscope/x",
        language: "zh",
        segments: [
          { startMs: 0, endMs: 9_000, text: "大家好，今天聊学习方法。" },
          { startMs: 40_000, endMs: 48_000, text: "最后总结一下。" },
        ],
        gaps: [{ startMs: 10_000, endMs: 40_000 }],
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
      expect(status.structured.next).toBe("read");
      expect(status.text).toContain("这几段没识别出来：00:10–00:40，原文里没有这些时间的内容");
      const step = lastLine(status.text);
      expect(step).toStartWith(
        "下一步：上面是识别出来的全部原文，直接据此回答用户的问题；注意有 1 段没识别出来",
      );
      expect(step).not.toContain("完整原文");
      const page = await toolHandlers.get_transcript(
        ctx,
        mcpTools.get_transcript.input.parse({ video_id: video.id }),
      );
      expect(page.text).toContain("这几段没识别出来：00:10–00:40");
    } finally {
      server.cleanup();
    }
  });

  test("a transcript made the usual way says none of it", async () => {
    const made = reading({});
    for (const text of [(await made.page()).text, (await made.context()).text]) {
      expect(text).not.toContain("备用服务");
      expect(text).not.toContain("没识别出来");
      expect(text).not.toContain("没有分出说话人");
      expect(text).not.toContain("重新转录没有成功");
    }
  });
});

describe("transcribing a video again", () => {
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

  async function transcribed(llm: boolean) {
    if (llm) {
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
    const { video } = await server.library.importFromExtension("alice", {
      kind: "subtitles",
      pageUrl: "https://www.bilibili.com/video/BV1ab411c7d9",
      title: "访谈",
      language: "zh",
      segments: [{ startMs: 0, endMs: 4000, text: "大家好，今天聊学习方法。" }],
    });
    return video.id;
  }

  test("of one already transcribed: says it is charged again and rewrites the notes, and the old transcript stays readable", async () => {
    const id = await transcribed(true);
    const asked = await toolHandlers.retry_transcription(ctx, { video_id: id });
    expect(asked.structured.reused).toBe(false);
    expect(asked.text.split("\n")).toEqual([
      "已请求重新转录：访谈。",
      "这会用用户自己的语音识别服务把整个视频重新识别一遍，按时长再计一次费；转好后原文换成新的一版，AI 笔记也会按新原文重写一遍（写笔记的模型同样计费；人工改过的笔记不会被覆盖，只标为过时）。转好之前，之前的原文和笔记照常可读。",
      `下一步：把上面这些告诉用户，然后调用 get_video_status（video_id: \`${id}\`），它会等待转录并报告进度；若失败先解释原因，不要无限重试。`,
    ]);

    // While the new one is on its way, the old one is read as usual, said to be the old one.
    const page = await toolHandlers.get_transcript(
      ctx,
      mcpTools.get_transcript.input.parse({ video_id: id }),
    );
    expect(page.text).toContain("大家好，今天聊学习方法。");
    expect(page.text).toContain(
      "这个视频正在重新转录：下面是之前那份原文，新的一版转好后会换掉它，版本号会变。",
    );
    const context = await toolHandlers.get_video_context(
      ctx,
      mcpTools.get_video_context.input.parse({ video_id: id }),
    );
    expect(context.structured.next_actions[0]).toStartWith(
      "正在重新转录：之前的原文照常可用 get_transcript 读",
    );

    // Asked again meanwhile: the same task, nothing charged twice.
    const again = await toolHandlers.retry_transcription(ctx, { video_id: id });
    expect(again.structured.reused).toBe(true);
    expect(again.text).toStartWith("复用正在处理的转录任务，没有再提交，不会多计费：访谈。");
    expect(again.text).not.toContain("再计一次费");
  });

  test("without a notes model, or of one that never had a transcript, nothing is said of notes being rewritten", async () => {
    // A video whose only transcription failed: there is nothing to replace.
    const failedOnce = await toolHandlers.transcribe_video(ctx, {
      url: "https://www.bilibili.com/video/BV1ab411c7d1",
      wait_seconds: 0,
    });
    const job = claimNextJob(server.db, "w", 90_000);
    expect(job?.videoId).toBe(failedOnce.structured.video.video_id);
    finishJob(server.db, job?.id ?? "", "w", { state: "failed", code: "asr_failed", detail: null });
    const retried = await toolHandlers.retry_transcription(ctx, {
      video_id: failedOnce.structured.video.video_id,
    });
    expect(retried.text).toContain("按时长再计一次费。");
    expect(retried.text).not.toContain("换成新的一版");

    const id = await transcribed(false);
    const asked = await toolHandlers.retry_transcription(ctx, { video_id: id });
    expect(asked.text).toContain("按时长再计一次费；转好后原文换成新的一版。转好之前");
    expect(asked.text).not.toContain("AI 笔记");
  });

  test("one too far off to wait for: the old transcript is offered to answer from meanwhile", async () => {
    const remade: ToolContext = {
      library: fakeLibrary([
        fakeVideo(
          "alice",
          "v1",
          {
            durationMs: 7_200_000,
            transcript: { state: "transcribing", progress: 5 },
            transcriptInfo: { origin: "asr", engine: "x", segmentCount: 20, revision: 1 },
          },
          fakeSegments(20),
        ),
      ]),
      uploadLinks: noUploadLinks,
      pipeline: fakePipeline(),
      userId: "alice",
      publicOrigin: "https://v.example.test",
      defaultWaitSeconds: 25,
    };
    const status = await toolHandlers.get_video_status(remade, { video_id: "v1", wait_seconds: 0 });
    expect(status.structured.next).toBe("later");
    expect(lastLine(status.text)).toContain(
      "之前那份原文还在，用户的问题可以先用 get_transcript 读它来回答（video_id: `v1`）；然后告诉用户",
    );
  });
});
