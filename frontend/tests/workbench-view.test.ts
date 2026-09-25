import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workbenchView, isSubmittingTask } from '../src/workbench/optimisticView.ts';
import { optimisticTask } from '../src/workbench/useTasks.ts';
import { MAX_MEDIA_SECONDS, MAX_UPLOAD_BYTES, type CapacitySnapshot } from "../src/api/tasks.ts";
import { describeBytesLimit, describeMinutesLimit, durationVerdict, mediaLimitsOf, oversizeReason } from "../src/workbench/mediaDuration.ts";

test('待撤销行在新轮询里仍隐藏，撤销后恢复最新服务端内容', () => {
  const a = optimisticTask({id:'a'});
  const b = optimisticTask({id:'b',progress:50});
  assert.deepEqual(workbenchView([a,b],new Set(['a']),null),[b]);
  assert.deepEqual(workbenchView([a,b],new Set(),null),[a,b]);
});

test('待确认提交与轮询共存，响应或失败只移除占位而不回滚新数据', () => {
  const pending = optimisticTask({id:'local-submit:probe'});
  const updated = optimisticTask({id:'real',progress:60});
  assert.deepEqual(workbenchView(undefined,new Set(),pending),[pending]);
  assert.deepEqual(workbenchView([updated],new Set(),pending),[pending,updated]);
  assert.deepEqual(workbenchView([updated],new Set(),null),[updated]);
  assert.equal(workbenchView(undefined,new Set(),null),undefined);
  assert.equal(isSubmittingTask(pending),true);
  assert.equal(isSubmittingTask(updated),false);
});

/* 媒体上限必须跟着服务端配置走。
   2026-09-14：服务端把时长上限从 1 小时放宽到 3 小时，页面仍然写着「≤ 60 分钟」，
   因为那个数字是前端硬编码的。这几条钉住「以 capacity 为准、拿不到才回落」。 */
test("上限以服务端 capacity 为准，拿不到时才回落到常量", () => {
  const full = mediaLimitsOf({
    active_mine: 0, per_user_limit: 3, active_total: 0, queue_limit: 10,
    max_media_seconds: 10800, max_media_bytes: 8 * 1024 ** 3,
  } as CapacitySnapshot);
  assert.deepEqual(full, { seconds: 10800, bytes: 8 * 1024 ** 3 });

  // 服务端版本旧、字段缺失
  const legacy = mediaLimitsOf({ active_mine: 0, per_user_limit: 3, active_total: 0, queue_limit: 10 } as CapacitySnapshot);
  assert.equal(legacy.seconds, MAX_MEDIA_SECONDS);
  assert.equal(legacy.bytes, MAX_UPLOAD_BYTES);

  // capacity 还没回来
  assert.deepEqual(mediaLimitsOf(undefined), { seconds: MAX_MEDIA_SECONDS, bytes: MAX_UPLOAD_BYTES });
});

test("预检用的是服务端上限，不是常量", () => {
  // 90 分钟的文件：1 小时上限该拒，3 小时上限该放行
  assert.equal(durationVerdict(5400, 3600).ok, false);
  assert.equal(durationVerdict(5400, 10800).ok, true);
  // 拒绝文案里的分钟数也要跟着上限走，不能写死 60
  const verdict = durationVerdict(20000, 10800);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reason?.includes("180 分钟"), verdict.reason ?? "");
});

test("上限文案按整小时/分钟分别成句", () => {
  assert.equal(describeMinutesLimit(3600), "1 小时");
  assert.equal(describeMinutesLimit(10800), "3 小时");
  assert.equal(describeMinutesLimit(2700), "45 分钟");
  assert.equal(describeBytesLimit(4 * 1024 ** 3), "4 GiB");
  assert.equal(describeBytesLimit(500 * 1024 ** 2), "500 MiB");
});

test("超过大小上限的说明写的是服务端配置的上限，不是默认的 4 GiB", () => {
  const reason = oversizeReason(3 * 1024 ** 3, 2 * 1024 ** 3);
  assert.ok(reason.includes("不能超过 2 GiB"), reason);
  assert.ok(reason.includes("3.0 GB"), reason);
});
