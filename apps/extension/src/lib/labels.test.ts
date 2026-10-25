import { expect, test } from "bun:test";
import {
  enginesShared,
  importStageText,
  keepPageOpen,
  launcherLabel,
  type Problem,
  SLOW_RETRYING,
  transcriptStatus,
} from "./labels";
import type { TabState } from "./messages";

const lookup = (over: Partial<TabState> = {}): TabState => ({
  serverOrigin: "https://verbatim.example.com",
  paired: true,
  page: null,
  unsupported: null,
  importing: null,
  video: null,
  problem: null,
  problemCode: null,
  problemTransient: null,
  newVersion: null,
  ...over,
});

const problem = (over: Partial<Problem>): Problem => ({
  message: "x",
  code: null,
  transient: null,
  ...over,
});

test("the launcher has something to say before the server has answered anything", () => {
  // Not yet looked up: the same word as on a page that turns out to be new, where a click hands it over.
  expect(launcherLabel({ tab: null, problem: null, importing: false }).text).toBe("转文字");
  expect(launcherLabel({ tab: lookup(), problem: null, importing: false }).text).toBe("转文字");
  // A lookup stuck on a slow connection is being made again, and says so; it is not "cannot connect".
  const slow = launcherLabel({
    tab: null,
    problem: problem({ transient: "slow" }),
    importing: false,
  });
  expect(slow).toEqual({ text: SLOW_RETRYING, tone: "busy" });
  const down = problem({ transient: "unreachable" });
  expect(launcherLabel({ tab: lookup(), problem: down, importing: false }).text).toBe("连不上");
  // Whatever else is wrong, a refused token or no token at all means: connect.
  const refused = problem({ code: "unauthorized" });
  expect(launcherLabel({ tab: lookup(), problem: refused, importing: false }).text).toBe("连接");
  const unpaired = lookup({ paired: false });
  expect(launcherLabel({ tab: unpaired, problem: null, importing: false }).text).toBe("连接");
});

test("while a page is handed over, nothing is said to be with the server before it was sent", () => {
  for (const platform of ["youtube", "bilibili", "douyin", "xiaoe"] as const) {
    expect(importStageText(platform, "reading", 0)).not.toContain("服务器");
    expect(importStageText(platform, "reading", 0)).not.toBe(importStageText(platform, "sent", 0));
  }
  // The long wait is the server fetching the audio: it says so, and for how long already.
  expect(importStageText("xiaoe", "sent", 12)).toContain("服务器正在取音频");
  expect(importStageText("xiaoe", "sent", 12)).toContain("12 秒");
  expect(importStageText("xiaoe", "reading", 5)).toContain("5 秒");
  // A second or two is not worth counting.
  expect(importStageText("xiaoe", "sent", 1)).not.toContain("秒");
});

test("sending lessons says about how long the ones still to go take, whatever the course's size", () => {
  // About two and a half seconds a lesson: the site's pause before each address, then Verbatim.
  expect(keepPageOpen(45)).toContain("还要大约两分钟");
  expect(keepPageOpen(100)).toContain("还要大约 4 分钟");
  expect(keepPageOpen(8)).toContain("还要大约 20 秒");
  // A lesson or two is not "a minute"; seconds come in tens.
  expect(keepPageOpen(1)).toContain("还要大约 10 秒");
  // Nothing left to send, or not known yet: no estimate, only the request to keep the page open.
  expect(keepPageOpen(0)).not.toContain("大约");
  expect(keepPageOpen(0)).toContain("别关掉这个页面");
});

test("the launcher and the status line say how much of the audio has arrived, once the server knows", () => {
  const fetching = (progress?: number | null) =>
    lookup({
      video: {
        id: "v",
        title: "t",
        platform: "xiaoe",
        sourceUrl: null,
        durationMs: null,
        createdAt: "2026-10-01T08:00:00.000Z",
        transcript:
          progress === undefined ? { state: "fetching" } : { state: "fetching", progress },
        notes: { state: "waiting" },
        coverUrl: null,
      },
    });
  expect(launcherLabel({ tab: fetching(42), problem: null, importing: false }).text).toBe(
    "获取音频 42%",
  );
  expect(launcherLabel({ tab: fetching(), problem: null, importing: false }).text).toBe("获取音频");
  expect(launcherLabel({ tab: fetching(null), problem: null, importing: false }).text).toBe(
    "获取音频",
  );
  expect(transcriptStatus({ state: "fetching", progress: 0 })).toBe("正在获取音频 0%");
  expect(transcriptStatus({ state: "fetching" })).toBe("正在获取音频");
});

test("a transcript two recognizers made is told apart from one the backup made alone", () => {
  expect(enginesShared("dashscope/qwen-audio-3.1-asr-flash + siliconflow/Qwen3-ASR-1.7B")).toBe(
    true,
  );
  expect(enginesShared("siliconflow/Qwen3-ASR-1.7B")).toBe(false);
  expect(enginesShared(null)).toBe(false);
});
