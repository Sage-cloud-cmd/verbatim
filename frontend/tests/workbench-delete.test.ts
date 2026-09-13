/**
 * 钉住「删除 → 5 秒内可撤销」的状态机（frontend/src/workbench/deleteQueue.ts）
 * 与它依赖的两个缓存操作（useTasks 的 removeTaskFromCache / restoreTaskToCache）。
 *
 * 这一段的每一种错都是**静默**的，屏幕上不会有任何报错：
 *   · 撤销之后 DELETE 照样发出去 → 用户以为救回来了，刷新之后任务没了
 *   · 到期之后 DELETE 没发出去   → 用户以为删掉了，刷新之后任务还在
 *   · 卸载时不兜底              → 关标签页那一下把已经确认的删除吞掉
 *   · 撤销时插回列表头           → 用户以为自己新建了一条
 * 所以这里用一个假时钟把三条边（撤销 / 到期 / 卸载）逐个走一遍。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { createDeleteQueue, UNDO_WINDOW_MS } from "../src/workbench/deleteQueue.ts";
import {
  insertTaskAtTop,
  optimisticTask,
  removeTaskFromCache,
  restoreTaskToCache,
  restoreTasks,
  TASKS_KEY,
} from "../src/workbench/useTasks.ts";
import type { TaskSummary } from "../src/api/tasks.ts";

/* ── 假时钟：只按「谁到期了」推进，不真的等 ────────────────────────────── */
function fakeClock() {
  let now = 0;
  let nextHandle = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer(fn: () => void, ms: number) {
      const handle = nextHandle++;
      timers.set(handle, { at: now + ms, fn });
      return handle;
    },
    clearTimer(handle: number) {
      timers.delete(handle);
    },
    advance(ms: number) {
      now += ms;
      for (const [handle, timer] of Array.from(timers)) {
        if (timer.at <= now) {
          timers.delete(handle);
          timer.fn();
        }
      }
    },
    live: () => timers.size,
  };
}

function harness() {
  const clock = fakeClock();
  const commits: Array<{ id: string; keepalive: boolean }> = [];
  const restored: string[] = [];
  const queue = createDeleteQueue<{ id: string }>({
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    commit: (entry, options) => commits.push({ id: entry.id, keepalive: options.keepalive }),
    restore: (entry) => restored.push(entry.id),
  });
  return { clock, commits, restored, queue };
}

test("窗口内撤销：一个 DELETE 都不发，行被放回去", () => {
  const { clock, commits, restored, queue } = harness();
  queue.schedule("t1", { id: "t1" });

  clock.advance(UNDO_WINDOW_MS - 1);
  assert.deepEqual(commits, [], "窗口还没到就发出去了");

  assert.equal(queue.undo("t1"), true);
  assert.deepEqual(restored, ["t1"]);

  // 撤销之后再怎么等，那个定时器都不该复活。
  clock.advance(UNDO_WINDOW_MS * 4);
  assert.deepEqual(commits, [], "撤销之后 DELETE 仍然发出去了");
  assert.equal(clock.live(), 0, "定时器没有被清掉");
  assert.deepEqual(queue.pending(), []);
});

test("窗口到期：真的发出 DELETE，而且只发一次", () => {
  const { clock, commits, queue } = harness();
  queue.schedule("t1", { id: "t1" });

  clock.advance(UNDO_WINDOW_MS);
  assert.deepEqual(commits, [{ id: "t1", keepalive: false }]);

  clock.advance(UNDO_WINDOW_MS * 3);
  assert.equal(commits.length, 1, "到期之后又发了一次");
  // 过期之后再点撤销（toast 已经关了，但键盘/读屏可能慢一步）什么都不该发生。
  assert.equal(queue.undo("t1"), false);
});

test("页面卸载：欠着的全部立刻发出去，并且标成 keepalive", () => {
  const { clock, commits, queue } = harness();
  queue.schedule("a", { id: "a" });
  clock.advance(1000);
  queue.schedule("b", { id: "b" });

  assert.deepEqual(queue.flush().sort(), ["a", "b"]);
  assert.deepEqual(
    commits.map((item) => item.keepalive),
    [true, true],
    "卸载时必须走能活过文档生命周期的通道",
  );
  assert.equal(clock.live(), 0, "flush 之后定时器要清干净");

  // 已经发过的不该在原定时刻再发一次。
  clock.advance(UNDO_WINDOW_MS * 2);
  assert.equal(commits.length, 2);
});

test("同一条连点两次：先来的照常走完，不会被后一次覆盖掉", () => {
  const { clock, commits, queue } = harness();
  queue.schedule("t1", { id: "t1" });
  clock.advance(UNDO_WINDOW_MS - 500);
  queue.schedule("t1", { id: "t1" });

  // 若第二次把定时器覆盖了，这一刻还不会发。
  clock.advance(500);
  assert.deepEqual(commits, [{ id: "t1", keepalive: false }]);
});

test("dispose 只清定时器，不发请求（组件卸载 ≠ 用户离开页面）", () => {
  const { clock, commits, queue } = harness();
  queue.schedule("t1", { id: "t1" });
  queue.dispose();
  clock.advance(UNDO_WINDOW_MS * 2);
  assert.deepEqual(commits, []);
  assert.equal(clock.live(), 0);
});

/* ── 缓存侧：乐观插入 / 移除 / 放回 ────────────────────────────────────── */

/** 只实现 get/setQueryData 的最小假 client：这三个函数用不到别的。 */
function fakeClient(initial: TaskSummary[] | undefined) {
  let data = initial;
  return {
    client: {
      getQueryData: () => data,
      setQueryData: (_key: unknown, updater: unknown) => {
        data = typeof updater === "function"
          ? (updater as (current: TaskSummary[] | undefined) => TaskSummary[])(data)
          : (updater as TaskSummary[] | undefined);
        return data;
      },
    },
    read: () => data,
  };
}

function make(id: string, createdAt: string, extra: Partial<TaskSummary> = {}): TaskSummary {
  return optimisticTask({ id, created_at: createdAt, title: id, ...extra });
}

test("optimisticTask 把不全的响应补成一条能直接渲染的行", () => {
  const task = optimisticTask({ id: "x1" });
  assert.equal(task.id, "x1");
  assert.equal(task.status, "pending");
  assert.equal(task.progress, 0);
  // 新任务不是失败态：重试按钮不该在它身上出现。
  assert.equal(task.retryable, false);
  assert.equal(task.retry_block_reason, null);
  assert.equal(task.imported_transcript, false);
  assert.ok(task.created_at, "缺 created_at 会让「刚提交」那一栏空着");
  // 响应给了值就用响应的，不许被默认值盖掉。
  const kept = optimisticTask({ id: "x2", title: "真标题", status: "processing", progress: 42 });
  assert.equal(kept.title, "真标题");
  assert.equal(kept.status, "processing");
  assert.equal(kept.progress, 42);
});

test("insertTaskAtTop 插到最前面，重复 id 不会变成两行", () => {
  const { client, read } = fakeClient([make("old", "2026-09-01T00:00:00Z")]);
  const previous = insertTaskAtTop(client as never, make("new", "2026-09-02T00:00:00Z"));
  assert.deepEqual(read()?.map((task) => task.id), ["new", "old"]);
  assert.deepEqual(previous?.map((task) => task.id), ["old"], "拿不到回滚快照");

  insertTaskAtTop(client as never, make("new", "2026-09-02T00:00:00Z"));
  assert.deepEqual(read()?.map((task) => task.id), ["new", "old"], "同一条被插了两次");

  restoreTasks(client as never, previous);
  assert.deepEqual(read()?.map((task) => task.id), ["old"], "回滚没有把列表还原");
});

test("removeTaskFromCache 交回被删的那条，好让撤销原样放回去", () => {
  const { client, read } = fakeClient([
    make("a", "2026-09-03T00:00:00Z"),
    make("b", "2026-09-02T00:00:00Z"),
    make("c", "2026-09-01T00:00:00Z"),
  ]);
  const removed = removeTaskFromCache(client as never, "b");
  assert.equal(removed?.id, "b");
  assert.deepEqual(read()?.map((task) => task.id), ["a", "c"]);
});

test("撤销把行放回**原来的位置**，不是列表头", () => {
  const { client, read } = fakeClient([
    make("a", "2026-09-03T00:00:00Z"),
    make("b", "2026-09-02T00:00:00Z"),
    make("c", "2026-09-01T00:00:00Z"),
  ]);
  const removed = removeTaskFromCache(client as never, "b");
  assert.ok(removed);
  restoreTaskToCache(client as never, removed);
  assert.deepEqual(
    read()?.map((task) => task.id),
    ["a", "b", "c"],
    "放回列表头会让人以为自己新建了一条",
  );

  // 放两次不该出现两行。
  restoreTaskToCache(client as never, removed);
  assert.equal(read()?.length, 3);
});

test("缓存键就是任务列表那一个（写错了乐观更新会写进一个没人读的键）", () => {
  assert.deepEqual([...TASKS_KEY], ["tasks"]);
});
