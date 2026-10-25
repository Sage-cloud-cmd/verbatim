import { afterEach, describe, expect, test } from "bun:test";
import { type JobErrorCode, mcpTools } from "@verbatim/contract";
import type { Platforms } from "@verbatim/core";
import { claimNextJob, finishJob, jobs, recordHeartbeat, user } from "@verbatim/db";
import { fakePlatforms, fakeRecognize } from "@verbatim/db/testing";
import { testServer } from "../testing";
import { toolErrorText } from "./errors";
import { fakeLibrary, fakePipeline, fakeVideo, noUploadLinks } from "./fake-library";
import { dbPipeline } from "./index";
import { type ToolContext, toolHandlers } from "./tools";

// What a model is told when something does not go through: the words have to be true, and the
// next step has to be one that can work. The rules themselves (what may be retried, the limits)
// are the library's and are not what is tested here.

let server: ReturnType<typeof testServer>;
let opened = false;
afterEach(() => {
  if (opened) server.cleanup();
  opened = false;
});

/**
 * The tools as alice on a real library, with a worker that is there but takes nothing itself.
 * Calls hold on for the server's usual 25 seconds on a clock that does not really wait.
 */
function world(platforms?: Partial<Platforms>, shiftMs = 0): ToolContext {
  server = testServer({ platforms: fakePlatforms(platforms) });
  opened = true;
  server.db.insert(user).values({ id: "alice", name: "alice", email: "a@example.test" }).run();
  recordHeartbeat(server.db, "w");
  let now = 0;
  return {
    library: server.library,
    uploadLinks: server.uploadLinks.owner,
    pipeline: dbPipeline(server.db, () => Date.now() + shiftMs),
    userId: "alice",
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: 25,
    clock: {
      now: () => now,
      async sleep(ms) {
        now += ms;
      },
    },
  };
}

const link = (suffix: string) => `https://www.bilibili.com/video/BV1ab411c7d${suffix}`;
const lastLine = (text: string) => text.split("\n").at(-1) ?? "";
const jobCount = () => server.db.select().from(jobs).all().length;

/** What the model reads when a tool refuses: the tool error text, or null when it answered. */
async function refusal(call: Promise<unknown>): Promise<string | null> {
  return call.then(
    () => null,
    (error: unknown) => toolErrorText(error),
  );
}

/** The worker takes the next job and it ends with this failure. */
function fail(code: JobErrorCode, detail: string | null = null) {
  const job = claimNextJob(server.db, "w", 90_000);
  if (!job) throw new Error("nothing was queued");
  finishJob(server.db, job.id, "w", { state: "failed", code, detail });
}

describe("a link that could not be turned into a video", () => {
  test("a short link that would not resolve is said to be just that, not an unfetchable source", async () => {
    const ctx = world({
      async recognize(input) {
        if (input.includes("b23.tv")) throw new Error("socket hang up while following the link");
        // v.douyin.com resolved, but not to a video.
        return input.includes("v.douyin.com") ? null : fakeRecognize(input);
      },
    });
    for (const url of [
      "【标题】 https://b23.tv/AbCdEfG 复制此链接",
      "https://v.douyin.com/iAbCdEf/",
    ]) {
      const said = await refusal(toolHandlers.transcribe_video(ctx, { url }));
      expect(said).toContain("这个短链接刚才没能解析出视频");
      expect(said).toContain("现在再调用一次 transcribe_video");
      expect(said).toContain("完整的视频链接");
      expect(said).not.toContain("create_upload_link");
    }
    // A full link to something the server does not fetch is still said to be that.
    const other = await refusal(
      toolHandlers.transcribe_video(ctx, { url: "https://www.xiaohongshu.com/explore/66aa" }),
    );
    expect(other).toContain("服务器抓不到这个链接");
    expect(other).not.toContain("短链接");
    expect(jobCount()).toBe(0);
  });
});

describe("handing a video over when the server cannot get it: the computer first", () => {
  const extension = "https://v.example.test/connect/extension";
  const sameLinkAgain =
    "交过去之后用同一个链接再调用一次 transcribe_video，它会找到这个视频并等它转完，不用去搜";

  test.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "YouTube 视频页"],
    ["https://app9.h5.xet.pomoho.com/p/course/video/v_abcdef123", "小鹅通课程的播放页"],
  ])("%s: the extension on a computer, then a recording on a phone", async (url, page) => {
    const said = (await refusal(toolHandlers.transcribe_video(world(), { url }))) ?? "";
    const [first, computer, phone] = said.split("\n");
    expect(first).toContain("把下面两种办法都告诉用户，电脑上的优先");
    expect(computer).toStartWith(`- 在电脑上（推荐），请他用 Chrome 打开这个${page}`);
    expect(computer).toContain("点页面右侧 Verbatim 的「转文字」");
    expect(computer).toContain(extension);
    expect(computer).toContain(sameLinkAgain);
    expect(phone).toStartWith("- 在手机或平板上：");
    expect(phone).toContain("create_upload_link");
    expect(said).not.toContain("search_videos");
  });

  test("a site the extension does not work on: the file itself, through an upload link, and no extension", async () => {
    const said =
      (await refusal(
        toolHandlers.transcribe_video(world(), { url: "https://www.xiaohongshu.com/explore/66aa" }),
      )) ?? "";
    expect(said).toContain(
      "Verbatim 浏览器扩展也只支持 B 站、抖音、YouTube、小鹅通和学丞，这个网站不在其中",
    );
    expect(said).toContain("下载下来（下载不了就连声音录屏），再调用 create_upload_link");
    expect(said).not.toContain("「转文字」");
    expect(said).not.toContain("在电脑上（推荐）");
  });

  test("a 学丞 course page: the extension hands the course over, and the lessons are listed after", async () => {
    const said =
      (await refusal(
        toolHandlers.transcribe_video(world(), { url: "https://ixuecheng.cn/course/detail?id=88" }),
      )) ?? "";
    expect(said).toContain("「转录整门课」");
    expect(said).toContain(extension);
    expect(said).toContain("用 list_videos 找到这些课");
    expect(said.indexOf("在电脑上")).toBeLessThan(said.indexOf("在手机上"));
  });

  test("a Bilibili or Douyin page that is not one video: ask for that video's link", async () => {
    for (const url of [
      "https://space.bilibili.com/123456",
      "https://www.douyin.com/user/MS4wLjABAAAA",
    ]) {
      const said = (await refusal(toolHandlers.transcribe_video(world(), { url }))) ?? "";
      expect(said).toContain("链接不是单个视频的页面");
      expect(said).toContain("打开要转的那一个视频");
      expect(said).not.toContain("create_upload_link");
    }
  });

  test("a Douyin video the server was refused: the extension on a computer before saving it on a phone", async () => {
    const ctx = world();
    const { video } = await server.library.submit("alice", {
      kind: "url",
      url: "https://www.douyin.com/video/7400000000000000001",
    });
    fail("download_failed", "抖音拒绝了这次请求");
    const status = await toolHandlers.get_video_status(ctx, { video_id: video.id });
    const step = lastLine(status.text);
    expect(step).toContain("抖音拒绝了这次请求");
    expect(step).toContain("在电脑上（推荐），请他用 Chrome 打开这个抖音视频页");
    expect(step).toContain(extension);
    expect(step).toContain(sameLinkAgain);
    expect(step.indexOf("在电脑上")).toBeLessThan(step.indexOf("在手机上"));
    expect(step).toContain("「分享」→「保存本地」");
  });

  test("audio that is gone: the extension only for its sites, an upload for an uploaded file", async () => {
    const gone = (platform: "upload" | "xiaoe") =>
      fakeVideo("alice", platform, {
        platform,
        sourceUrl:
          platform === "upload" ? null : "https://app9.h5.xet.pomoho.com/p/course/video/v_1",
        transcript: { state: "ready" },
        transcribeAgain: false,
      });
    const ctx: ToolContext = {
      library: fakeLibrary([gone("upload"), gone("xiaoe")]),
      uploadLinks: noUploadLinks,
      pipeline: fakePipeline(),
      userId: "alice",
      publicOrigin: "https://v.example.test",
      defaultWaitSeconds: 0,
    };
    const upload =
      (await refusal(toolHandlers.retry_transcription(ctx, { video_id: "upload" }))) ?? "";
    expect(upload).toContain("用 create_upload_link 再上传一次原文件");
    expect(upload).not.toContain("「转文字」");
    const xiaoe =
      (await refusal(toolHandlers.retry_transcription(ctx, { video_id: "xiaoe" }))) ?? "";
    expect(xiaoe).toContain("在电脑上（推荐），请他用 Chrome 打开这个视频的原页面");
    expect(xiaoe).toContain("在手机上，请他连声音录屏");
  });
});

describe("the limit on transcriptions going at once", () => {
  test("says which limit, lists what holds the places, and submits nothing", async () => {
    const ctx = world();
    for (const suffix of ["1", "2", "3"]) {
      await toolHandlers.transcribe_video(ctx, { url: link(suffix) });
    }
    const said = await refusal(toolHandlers.transcribe_video(ctx, { url: link("4") }));
    expect(said).toContain("同时转录的视频到了上限");
    expect(said).toContain("现在有 3 个");
    for (const suffix of ["1", "2", "3"]) expect(said).toContain(`《${link(suffix)}》排队中`);
    expect(said).not.toContain(link("4"));
    expect(said).toContain('list_videos（category: "active"）');
    expect(said).toContain("不要现在重试");
    expect(jobCount()).toBe(3);
  });

  test("a retry that runs into it is told the same", async () => {
    const ctx = world();
    const failed = await toolHandlers.transcribe_video(ctx, { url: link("1") });
    fail("asr_failed");
    for (const suffix of ["2", "3", "4"]) {
      await toolHandlers.transcribe_video(ctx, { url: link(suffix) });
    }
    const said = await refusal(
      toolHandlers.retry_transcription(ctx, { video_id: failed.structured.video.video_id }),
    );
    expect(said).toContain("同时转录的视频到了上限");
    expect(said).toContain("现在有 3 个");
  });
});

describe("a link that is already in the library", () => {
  test("a failed video pasted again is said to be submitted again; one in progress is not", async () => {
    const ctx = world();
    const first = await toolHandlers.transcribe_video(ctx, { url: link("1") });
    expect(first.structured).toMatchObject({ reused: false, resubmitted: false });
    expect(first.text).toStartWith("已提交转录：");

    // Pasted again while its first job is still queued: nothing is done.
    const twice = await toolHandlers.transcribe_video(ctx, { url: link("1") });
    expect(twice.structured).toMatchObject({ reused: true, resubmitted: false, next: "wait" });
    expect(twice.text).toStartWith("这个视频已经在库里，没有重复提交：");
    expect(jobCount()).toBe(1);

    fail("asr_failed");
    const again = await toolHandlers.transcribe_video(ctx, { url: link("1") });
    expect(again.structured).toMatchObject({ reused: true, resubmitted: true, next: "wait" });
    expect(again.text).toStartWith("这个视频在库里，上次转录没有成功，这次已经重新提交转录：");
    expect(jobCount()).toBe(2);
    expect(mcpTools.transcribe_video.output.safeParse(again.structured).success).toBe(true);
  });

  test("a retry that was queued some time ago is not this call's doing", async () => {
    // The same story, looked at five seconds after the second job was queued.
    const ctx = world(undefined, 5_000);
    await toolHandlers.transcribe_video(ctx, { url: link("1") });
    fail("asr_failed");
    await toolHandlers.retry_transcription(ctx, {
      video_id: (await server.library.listVideos("alice", { limit: 1 })).items[0]?.id ?? "",
    });
    const pasted = await toolHandlers.transcribe_video(ctx, { url: link("1") });
    expect(pasted.structured).toMatchObject({ reused: true, resubmitted: false });
    expect(pasted.text).toStartWith("这个视频已经在库里，没有重复提交：");
    expect(jobCount()).toBe(2);
  });
});

describe("a transcription that failed", () => {
  // The source itself is the obstacle; the person's recognition service has to be put right
  // first; or it may simply work the next time.
  const noUse = "原样重试不会成功，不要调用 retry_transcription";
  const needsFix = "解决之前重试还会失败，不要调用 retry_transcription";
  const mayHelp = "再试一次可能成功，但只在用户要求时才调用 retry_transcription";
  const cases: [JobErrorCode, string, string][] = [
    ["media_too_long", noUse, "再试一次可能成功"],
    ["media_too_large", noUse, "再试一次可能成功"],
    ["source_unsupported", noUse, "再试一次可能成功"],
    ["source_unavailable", noUse, "再试一次可能成功"],
    ["asr_not_configured", needsFix, "再试一次可能成功"],
    ["asr_auth_failed", needsFix, "再试一次可能成功"],
    [
      "asr_quota_exceeded",
      "把语音识别服务配好（Key 有效、额度够）：https://v.example.test/settings，自己处理不了就联系站长",
      "原样重试",
    ],
    ["asr_failed", mayHelp, "不会成功"],
    ["download_failed", mayHelp, "还会失败"],
    ["timed_out", mayHelp, "不会成功"],
    ["canceled", mayHelp, "不会成功"],
    ["internal", mayHelp, "还会失败"],
  ];
  test.each(cases)(
    "%s: every tool that meets it says whether a retry is worth it",
    async (code, says, never) => {
      const ctx = world();
      const submitted = await toolHandlers.transcribe_video(ctx, { url: link("1") });
      const id = submitted.structured.video.video_id;
      fail(code, "原因的细节");

      const status = await toolHandlers.get_video_status(ctx, { video_id: id });
      const reading = await refusal(
        toolHandlers.get_transcript(ctx, mcpTools.get_transcript.input.parse({ video_id: id })),
      );
      const context = await toolHandlers.get_video_context(
        ctx,
        mcpTools.get_video_context.input.parse({ video_id: id }),
      );
      expect(status.structured.next).toBe("failed");
      for (const text of [
        lastLine(status.text),
        reading,
        context.structured.next_actions.join("\n"),
      ]) {
        expect(text).toContain(says);
        expect(text).not.toContain(never);
        expect(text).not.toContain("详情页");
      }
      // The reason itself is said where the failure is reported.
      expect(lastLine(status.text)).toContain("原因的细节");
      expect(reading).toContain("原因的细节");
    },
  );

  test("when the audio is gone and the source cannot be fetched, a retry is not offered at all", async () => {
    const gone = fakeVideo("alice", "v1", {
      platform: "upload",
      sourceUrl: null,
      transcript: { state: "failed", error: { code: "asr_failed", detail: null } },
      notes: { state: "waiting" },
      transcribeAgain: false,
    });
    const ctx: ToolContext = {
      library: fakeLibrary([gone]),
      uploadLinks: noUploadLinks,
      pipeline: fakePipeline(),
      userId: "alice",
      publicOrigin: "https://v.example.test",
      defaultWaitSeconds: 0,
    };
    const status = await toolHandlers.get_video_status(ctx, { video_id: "v1" });
    expect(lastLine(status.text)).toContain("不能直接重试");
    expect(lastLine(status.text)).toContain("create_upload_link");
    expect(lastLine(status.text)).not.toContain("retry_transcription");
  });
});

describe("a search that finds nothing", () => {
  async function library(minutes: number) {
    const ctx = world();
    const { video } = await server.library.importFromExtension("alice", {
      kind: "subtitles",
      pageUrl: link("1"),
      title: "北大学霸访谈",
      language: "zh",
      durationMs: minutes * 60_000,
      segments: [
        { startMs: 0, endMs: 4000, text: "每天晚上的时间安排其实很简单。" },
        { startMs: 4000, endMs: 9000, text: "先把作业写完，再去看课外书。" },
      ],
    });
    const search = async (query: string, inVideo = true) =>
      toolHandlers.search_videos(
        ctx,
        mcpTools.search_videos.input.parse({ query, ...(inVideo ? { video_id: video.id } : {}) }),
      );
    return { id: video.id, search };
  }

  test("is not read as never said: the search is literal, and a short video is simply read", async () => {
    const { id, search } = await library(12);
    // The user's word for it, a question, and two keywords: none is what was spoken.
    for (const query of ["时间管理", "他怎么安排晚上的时间", "时间安排 课外书"]) {
      const result = await search(query);
      expect(result.structured.total).toBe(0);
      const said = lastLine(result.text);
      expect(said).toContain("没有命中，但这不代表没讲到");
      expect(said).toContain("同一句内");
      expect(said).toContain(
        `这个视频不长，直接用 get_transcript 读全文更可靠（video_id: \`${id}\`）`,
      );
    }
    // What was spoken is found, and then none of this is said.
    const found = await search("时间安排");
    expect(found.structured.total).toBe(1);
    expect(found.text).not.toContain("没有命中");
  });

  test("a long video is pointed to its outline, the whole library to the list", async () => {
    const { search } = await library(90);
    const inVideo = lastLine((await search("时间管理")).text);
    expect(inVideo).toContain("没有命中，但这不代表没讲到");
    expect(inVideo).toContain("get_video_notes 的时间目录");
    expect(inVideo).not.toContain("读全文");
    const anywhere = lastLine((await search("时间管理", false)).text);
    expect(anywhere).toContain("没有命中，但这不代表没讲到");
    expect(anywhere).toContain("list_videos");
    expect(anywhere).not.toContain("这个视频");
  });
});
