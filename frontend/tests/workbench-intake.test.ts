/**
 * 钉住工作台「提交这条路」上的三段纯逻辑：
 *   1. 筛选值 ↔ 地址栏（frontend/src/workbench/filterUrl.ts）
 *   2. 上传前的时长预检（frontend/src/workbench/mediaDuration.ts）
 *   3. 链接识别给出的**出路**（frontend/src/workbench/platform.ts）
 *
 * 三段的共同点是「判错了不会报错」：
 *   · 筛选写错参数 → 刷新之后默默回到「全部」，用户以为自己没点上
 *   · 时长判严一格 → 一个后端本来收得下的文件被网页挡在门外
 *   · 提示丢了动作 → 屏幕上只剩一句正确但走不通的说明
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_MEDIA_SECONDS } from "../src/api/tasks.ts";
import { DEFAULT_FILTER, filterSearch, isTaskFilter, parseFilter } from "../src/workbench/filterUrl.ts";
import { describeSeconds, durationVerdict } from "../src/workbench/mediaDuration.ts";
import { detect, needsReupload } from "../src/workbench/platform.ts";
import { optimisticTask } from "../src/workbench/useTasks.ts";

/* ── 1. 筛选 ↔ 地址栏 ─────────────────────────────────────────────────── */

test("四个筛选值都能从地址栏读回来", () => {
  for (const value of ["all", "running", "done", "failed"]) {
    assert.equal(parseFilter(`?status=${value}`), value);
    assert.equal(isTaskFilter(value), true);
  }
  // 带不带前导 ? 都要认。
  assert.equal(parseFilter("status=failed"), "failed");
});

test("认不出来的参数回默认值，不抛错", () => {
  for (const search of ["", "?", "?status=", "?status=nope", "?other=1", "?status=all&x=2"]) {
    assert.equal(typeof parseFilter(search), "string");
  }
  assert.equal(parseFilter("?status=nope"), DEFAULT_FILTER);
  assert.equal(parseFilter(""), DEFAULT_FILTER);
  assert.equal(isTaskFilter("nope"), false);
  assert.equal(isTaskFilter(null), false);
});

test("默认值不写进地址：/ 和 /?status=all 不该是两个地址", () => {
  assert.equal(filterSearch("", "all"), "");
  assert.equal(filterSearch("?status=failed", "all"), "");
});

test("写回时保留其它参数，只动 status", () => {
  assert.equal(filterSearch("?next=%2Ftasks%2Fx", "failed"), "?next=%2Ftasks%2Fx&status=failed");
  assert.equal(filterSearch("?status=done&next=1", "running"), "?status=running&next=1");
  assert.equal(filterSearch("?status=done&next=1", "all"), "?next=1");
});

test("读回来的值等于写进去的值（四个筛选来回一趟）", () => {
  for (const value of ["all", "running", "done", "failed"] as const) {
    assert.equal(parseFilter(filterSearch("", value)), value);
  }
});

/* ── 2. 时长预检 ──────────────────────────────────────────────────────── */

test("超过 60 分钟当场拦下，并把实际时长说出来", () => {
  const verdict = durationVerdict(66 * 60);
  assert.equal(verdict.ok, false);
  assert.match(verdict.reason ?? "", /1 小时 06 分/);
  assert.match(verdict.reason ?? "", /60 分钟/);
});

test("恰好等于上限要放行：后端是 > 才拒，前端严一格就会出现「网页说太长、接口其实收」", () => {
  assert.equal(durationVerdict(MAX_MEDIA_SECONDS).ok, true);
  assert.equal(durationVerdict(MAX_MEDIA_SECONDS + 1).ok, false);
});

test("读不到时长一律放行，不能把合法文件挡在门外", () => {
  for (const value of [null, Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
    assert.equal(durationVerdict(value).ok, true, String(value));
  }
});

test("时长上限来自 api/tasks 那一份常量，不在前端另写一个 3600", () => {
  assert.equal(MAX_MEDIA_SECONDS, 3600);
  // 显式传别的上限时也要跟着变：这条保证它是参数而不是写死的判断。
  assert.equal(durationVerdict(120, 60).ok, false);
  assert.equal(durationVerdict(120, 600).ok, true);
});

test("时长的说法对人可读", () => {
  assert.equal(describeSeconds(59), "0 分 59 秒");
  assert.equal(describeSeconds(3600), "1 小时 00 分");
  assert.equal(describeSeconds(3960), "1 小时 06 分");
});

/* ── 3. 提示带出路 ────────────────────────────────────────────────────── */

test("抖音 / YouTube / 小鹅通：说明之外必须给出两条可点的路", () => {
  for (const url of [
    "https://v.douyin.com/abcdef/",
    "https://www.youtube.com/watch?v=abc",
    "https://x.xiaoe-tech.com/p/course/video",
  ]) {
    const result = detect(url);
    assert.equal(result.submittable, false, url);
    assert.ok(result.reason, url);
    assert.deepEqual(result.actions, ["paste", "file"], url);
  }
});

test("B 站链接是好消息，不需要出路按钮", () => {
  const result = detect("https://www.bilibili.com/video/BV1DAgS6SEga");
  assert.equal(result.submittable, true);
  assert.equal(result.actions, undefined);
  assert.equal(result.reason, undefined);
});

test("没识别出链接时至少给一条「选择文件」", () => {
  const result = detect("今天讲设计隔离");
  assert.equal(result.submittable, false);
  assert.deepEqual(result.actions, ["file"]);
});

test("说明句子里不再复述按钮上已经写着的动作", () => {
  // 出路是旁边那两颗按钮，句子里再写一遍「请用『选择文件』」，
  // 读的人还得先分辨这是两条路还是一条。
  const other = detect("https://example.com/a.mp4");
  assert.deepEqual(other.actions, ["paste", "file"]);
  assert.doesNotMatch(other.reason ?? "", /选择文件/);
  const douyin = detect("https://v.douyin.com/abcdef/");
  assert.doesNotMatch(douyin.reason ?? "", /选择文件/);
});

test("分享文案里夹着链接也要认出来（抖音复制过来就是一整段话）", () => {
  const result = detect("7.68 复制打开抖音 https://v.douyin.com/abcdef/ 看看这个视频");
  assert.equal(result.kind, "douyin");
  assert.deepEqual(result.actions, ["paste", "file"]);
});

/* ── 4. 「重新上传」的判定 ─────────────────────────────────────────────── */

test("媒体被清理掉的上传任务：主操作换成「重新上传」", () => {
  const gone = optimisticTask({
    id: "t1",
    status: "failed",
    source_type: "upload",
    retryable: false,
    retry_block_reason: "上传媒体已不存在，请重新上传",
  });
  assert.equal(needsReupload(gone), true);
});

test("其它不能重试的失败不走「重新上传」——传文件对它们没有用", () => {
  const cases: Array<Partial<import("../src/api/tasks.ts").TaskSummary>> = [
    // 抖音：临时音频，出路是回原视频页重新导入
    { source_type: "douyin", retryable: false },
    // 导入的字幕：根本没有媒体
    { source_type: "bilibili", imported_transcript: true, retryable: false },
    // 演示任务
    { source_type: "demo", retryable: false },
    // 还能重试的上传失败：出路是「重试」，不是再传一遍
    { source_type: "upload", retryable: true },
  ];
  for (const extra of cases) {
    const task = optimisticTask({ id: "t", status: "failed", ...extra });
    assert.equal(needsReupload(task), false, JSON.stringify(extra));
  }
  // 没失败的任务永远不是这一支
  assert.equal(
    needsReupload(optimisticTask({ id: "t", status: "processing", source_type: "upload" })),
    false,
  );
});
