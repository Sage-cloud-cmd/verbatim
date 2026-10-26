import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { TranscriptState, VideoDetail } from "@verbatim/contract";
import { createElement, type FunctionComponent } from "react";
import { openFormPage } from "../../testing/formPage";
import { untyped } from "../../testing/page";

const page = await openFormPage((ms) => jest.advanceTimersByTime(ms));
const scope = globalThis as unknown as Record<string, unknown>;
scope.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
const elements = (page.window as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement
  .prototype as unknown as Record<string, unknown>;
/** Paragraphs brought into view, by their place in the transcript. */
const scrolledTo: string[] = [];
elements.scrollIntoView = function (this: Element) {
  scrolledTo.push(this.getAttribute("data-index") ?? "");
};
afterAll(() => {
  delete scope.ResizeObserver;
  delete elements.scrollIntoView;
});
afterAll(page.close);
beforeEach(() => {
  jest.useFakeTimers();
  scrolledTo.length = 0;
});
afterEach(async () => {
  await page.finish();
  jest.useRealTimers();
});

type Props = {
  view: { video: VideoDetail; complete: boolean };
  visible: boolean;
  activeMs: number | null;
  scrollRequest: null;
  onSeek: (ms: number) => void;
  onRetry: () => void;
  retrying: boolean;
};
const { Transcript } = (await import(untyped("./Transcript.tsx"))) as {
  Transcript: FunctionComponent<Props>;
};

const INFO = { origin: "asr", engine: null, segmentCount: 3, revision: 4 } as const;

function video(
  transcript: TranscriptState,
  info: Partial<NonNullable<VideoDetail["transcriptInfo"]>> = {},
  transcribeAgain = true,
): VideoDetail {
  return {
    id: "v1",
    title: "讲座",
    platform: "bilibili",
    sourceUrl: "https://www.bilibili.com/video/BV1xx411c7mD",
    durationMs: 600_000,
    createdAt: "2026-10-01T00:00:00.000Z",
    transcriptRevision: 4,
    transcript,
    notes: { state: "none" },
    coverUrl: null,
    language: "zh",
    transcriptInfo: { ...INFO, ...info },
    media: { available: true, expiresAt: null },
    transcribeAgain,
    notesDraft: null,
    notesThinking: null,
  };
}

/** The transcript pane of `of`, with a transcript of three sentences a few minutes apart. */
async function pane(of: VideoDetail) {
  page.api.answer("GET /api/videos/v1/transcript", {
    json: {
      segments: [
        { index: 0, startMs: 0, endMs: 4_000, text: "开头的一句。" },
        { index: 1, startMs: 120_000, endMs: 124_000, text: "两分钟时的一句。" },
        { index: 2, startMs: 300_000, endMs: 304_000, text: "五分钟时的一句。" },
      ],
      totalSegments: 3,
      revision: 4,
      nextCursor: null,
    },
  });
  page.api.answer("GET /api/health", {
    json: { ok: true, version: "0.6.0", worker: { alive: true, lastSeenAt: null } },
  });
  const seeks: number[] = [];
  const retries: string[] = [];
  const view = await page.show(
    createElement(Transcript, {
      view: { video: of, complete: true },
      visible: true,
      activeMs: null,
      scrollRequest: null,
      onSeek: (ms) => seeks.push(ms),
      onRetry: () => retries.push("retry"),
      retrying: false,
    }),
  );
  await page.wait(50);
  const text = () => view.container.textContent ?? "";
  const button = (label: string) =>
    [...view.container.querySelectorAll("button")].find((b) => b.textContent === label);
  return { view, text, button, seeks, retries };
}

const REFUSED = { code: "asr_quota_exceeded", detail: "百炼返回 HTTP 400（Arrearage）" } as const;

test("a transcription again that failed says so above the earlier text, which stays to read", async () => {
  const shown = await pane(video({ state: "ready", retryFailed: REFUSED }));
  expect(shown.text()).toContain(
    "重新转录没成功：语音识别的余额或免费额度不够了。下面是上一次的原文，照常可看。",
  );
  expect(shown.text()).toContain("百炼返回 HTTP 400（Arrearage）");
  expect(shown.text()).toContain("两分钟时的一句。");
  // What helps: the provider's settings, and trying once more.
  const settings = shown.view.container.querySelector('a[href="/settings#providers"]');
  expect(settings?.textContent).toBe("去设置");
  const again = shown.button("再试一次");
  if (!again) throw new Error("no 再试一次");
  await page.fire(again, "click");
  expect(shown.retries).toEqual(["retry"]);
});

test("only what helps is offered: no settings for a failure that is not theirs, no retry without audio", async () => {
  const offered = async (code: "asr_failed" | "asr_quota_exceeded", transcribeAgain: boolean) => {
    const shown = await pane(
      video({ state: "ready", retryFailed: { code, detail: null } }, {}, transcribeAgain),
    );
    expect(shown.text()).toContain("重新转录没成功：");
    return {
      settings: shown.view.container.querySelector('a[href="/settings#providers"]') !== null,
      again: shown.button("再试一次") !== undefined,
    };
  };
  // The recognizer failed, the audio is there: try again; nothing to set.
  expect(await offered("asr_failed", true)).toEqual({ settings: false, again: true });
  // The account was refused, and the server cannot get the audio again: settings only.
  expect(await offered("asr_quota_exceeded", false)).toEqual({ settings: true, again: false });
  expect(await offered("asr_failed", false)).toEqual({ settings: false, again: false });
});

test("a transcript the latest attempt made says nothing of the kind", async () => {
  const shown = await pane(video({ state: "ready" }));
  expect(shown.text()).not.toContain("重新转录没成功");
  expect(shown.text()).not.toContain("没识别出文字");
  expect(shown.text()).not.toContain("没有区分说话人");
});

test("stretches with sound and no text are named, each a place to listen", async () => {
  const gaps = [
    { startMs: 125_000, endMs: 171_000 },
    { startMs: 298_000, endMs: 316_000 },
  ];
  const shown = await pane(video({ state: "ready" }, { gaps }));
  expect(shown.text()).toContain("这 2 段有声音，但没识别出文字：");
  const chip = shown.button("02:05–02:51");
  expect(shown.button("04:58–05:16")).toBeDefined();
  if (!chip) throw new Error("no chip for the first stretch");
  await page.fire(chip, "click");
  // The player goes there; the text around it (the sentence before the hole) comes into view.
  expect(shown.seeks).toEqual([125_000]);
  expect(scrolledTo).toEqual(["1"]);
});

test("voices that were not told apart say why", async () => {
  const why = "区分说话人的那一步没成功（百炼返回 HTTP 500）";
  const shown = await pane(video({ state: "ready" }, { speakersMissing: why }));
  expect(shown.text()).toContain(`这次没有区分说话人：${why}`);
});

test("the backup having done a few stretches is not told as having done it all", async () => {
  const partly = "百炼响应超时（只有 02:05–04:00 由兜底那家转写，其余是先用的那家转的）";
  const both = "dashscope/qwen-audio-3.1-asr-flash + siliconflow/FunAudioLLM/SenseVoiceSmall";
  const mixed = await pane(video({ state: "ready" }, { engine: both, backupBecause: partly }));
  expect(mixed.text()).toContain(`有几段先用的那家没转成，由兜底那家补上：${partly}`);
  expect(mixed.text()).not.toContain("这次全部是兜底那家转的");

  // The backup made all of it: as before.
  const whole = await pane(
    video(
      { state: "ready" },
      { engine: "siliconflow/FunAudioLLM/SenseVoiceSmall", backupBecause: "百炼欠费" },
    ),
  );
  expect(whole.text()).toContain("这次全部是兜底那家转的（先用的那家没转成）：百炼欠费");
});

test("fetching shows how much of the audio has arrived, when that is known", async () => {
  const shown = await pane(video({ state: "fetching", progress: 45 }));
  expect(shown.text()).toContain("正在获取音频 45%");
  const bar = shown.view.container.querySelector('[role="progressbar"]');
  expect(bar?.getAttribute("aria-label")).toBe("获取音频进度");
  expect(bar?.getAttribute("aria-valuenow")).toBe("45");
  const unknown = await pane(video({ state: "fetching", progress: null }));
  expect(unknown.view.container.querySelector('[role="progressbar"]')).toBeNull();
});
