/**
 * 钉住「数据与空间」的视图推导（frontend/src/dialogs/storageState.ts）。
 *
 * 这里真正要防的是**禁用态的来源**。老 `static/data-space.js` 把「正在请求」
 * 和「没有可清理的数据」揉进同一个 disabled 赋值，于是：摘要还没到达时
 * 清理按钮是可点的（点下去清 0 个），任何一次没走到 finally 的异常又会把
 * 按钮永久卡死。这里的规矩是：可点与否**只**由摘要推导，一行别的都不掺。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { StorageSummary } from "../src/api/storage.ts";
import {
  RETENTION_CHOICES,
  cleanupResultText,
  retentionSavedText,
  storageView,
} from "../src/dialogs/storageState.ts";

function summary(overrides: Partial<StorageSummary> = {}): StorageSummary {
  return {
    retention_days: 7,
    task_count: 0,
    active_count: 0,
    finished_count: 0,
    expired_count: 0,
    file_bytes: 0,
    data_bytes: 0,
    total_bytes: 0,
    next_expiry_at: null,
    ...overrides,
  };
}

test("禁用态只看 expired_count / finished_count，不看别的任何东西", () => {
  const nothing = storageView(summary());
  assert.equal(nothing.cleanupExpiredDisabled, true);
  assert.equal(nothing.cleanupFinishedDisabled, true);

  const some = storageView(summary({ expired_count: 3, finished_count: 9 }));
  assert.equal(some.cleanupExpiredDisabled, false);
  assert.equal(some.cleanupFinishedDisabled, false);
});

test("已完成但没过期：只能删全部，不能「清理过期」", () => {
  // 这是最容易搞混的一组：finished 有值、expired 是 0。
  const view = storageView(summary({ finished_count: 5, expired_count: 0 }));
  assert.equal(view.cleanupExpiredDisabled, true);
  assert.equal(view.cleanupFinishedDisabled, false);
  assert.equal(view.cleanupExpiredLabel, "暂无已过期数据");
});

test("按钮文案自带数量，用户点之前就知道会删掉几个", () => {
  assert.equal(storageView(summary({ expired_count: 4 })).cleanupExpiredLabel, "清理 4 个已过期任务");
});

test("计数行：没有处理中 / 可清理时不硬说「0 个」", () => {
  assert.equal(storageView(summary({ task_count: 12 })).counts, "12 个任务");
  assert.equal(
    storageView(summary({ task_count: 12, active_count: 2, expired_count: 3 })).counts,
    "12 个任务，2 个处理中，3 个可清理",
  );
});

test("下一项到期：没有可到期的任务时换一句，绝不编一个日期出来", () => {
  const none = storageView(summary({ retention_days: 14 }));
  assert.match(none.expiry, /任务完成后保存 14 天/);
  assert.match(none.expiry, /进行中的任务不会被清理/);

  const soon = storageView(summary({ next_expiry_at: "2026-09-20T03:04:00+00:00" }));
  assert.match(soon.expiry, /下一项任务预计在 .+ 到期/);
  assert.match(soon.expiry, /进行中的任务不会被清理/);
});

test("不带时区的 ISO 按 UTC 补齐，和带 +00:00 的那份算出同一个时刻", () => {
  // 历史数据里存的是 `2026-09-20T03:04:00`（没有时区后缀）。不补 Z 的话
  // 浏览器按**本地时区**解释它，东八区的用户会看到一个早 8 小时的到期时间——
  // 而这一行正是他判断「我还有多久」的唯一依据。
  const naive = storageView(summary({ next_expiry_at: "2026-09-20T03:04:00" }));
  const explicit = storageView(summary({ next_expiry_at: "2026-09-20T03:04:00+00:00" }));
  assert.equal(naive.expiry, explicit.expiry);
  assert.doesNotMatch(naive.expiry, /Invalid/);
});

test("坏日期不会让整行变成 Invalid Date", () => {
  const view = storageView(summary({ next_expiry_at: "不是时间" }));
  assert.doesNotMatch(view.expiry, /Invalid/);
  assert.match(view.expiry, /任务完成后保存/);
});

test("字节数走全站同一个 formatBytes，三处口径一致", () => {
  const view = storageView(
    summary({ total_bytes: 1536, file_bytes: 1024, data_bytes: 512 }),
  );
  assert.equal(view.total, "1.5 KB");
  assert.equal(view.files, "1.0 KB");
  assert.equal(view.data, "512 B");
});

test("清理结果：成功 / 部分失败 / 没有可清理，三句话各不相同", () => {
  assert.deepEqual(
    cleanupResultText({ deleted: ["a", "b"], failed_count: 0, freed_bytes: 2048 }),
    { text: "已删除 2 个任务，释放 2.0 KB。", ok: true },
  );
  assert.deepEqual(
    cleanupResultText({ deleted: ["a"], failed_count: 2, freed_bytes: 1024 }),
    { text: "已删除 1 个任务，另有 2 个未能清理，请稍后重试。", ok: false },
  );
  assert.deepEqual(cleanupResultText({ deleted: [], failed_count: 0, freed_bytes: 0 }), {
    text: "没有需要清理的数据。",
    ok: true,
  });
});

test("保存期限的成功文案说清楚「现有任务也按新期限算」", () => {
  assert.equal(
    retentionSavedText(14),
    "以后完成的任务会按 14 天保存，现有任务也按新期限计算。",
  );
});

test("只提供后端接受的那两档：多一档就是一个必然 400 的选项", () => {
  assert.deepEqual([...RETENTION_CHOICES], [7, 14]);
});
