/**
 * 钉住对话线程的三个判定：只读、删除后选谁、一次问答落地怎么接。
 *
 * 回归的缺陷分别是——
 *   · 用户改过一条字幕之后，界面还在鼓励他继续提问，按下发送才收一个 409；
 *   · 删掉当前对话后列表闪成空态再跳回来；
 *   · 隐式建线程（首次提问不带 thread_id）之后本地拿不到新线程的身份。
 *
 * 这里用的是**真实**的判定模块（chat/threads.ts），纯函数、无 React、无 DOM。
 *
 * 跑法：node --test frontend/tests/*.test.ts（Node 24 原生剥类型，无需构建）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatMessage, ChatThread } from "../src/api/detail.ts";
import {
  appendTurn,
  describeReadOnly,
  describeRetention,
  nextThreadAfter,
  threadLabel,
  threadReadOnly,
} from "../src/chat/threads.ts";

function thread(patch: Partial<ChatThread> = {}): ChatThread {
  return {
    id: "t1",
    title: "这条视频讲了什么",
    message_count: 4,
    content_revision: 3,
    stale: false,
    remaining_seconds: 7 * 24 * 3600,
    expires_soon: false,
    updated_at: "2026-09-04T10:00:00Z",
    ...patch,
  };
}

function message(role: ChatMessage["role"], content: string, id: string): ChatMessage {
  return { id, role, content };
}

test("线程与任务的 content_revision 一致时可以继续提问", () => {
  assert.equal(threadReadOnly(thread(), 3), false);
});

test("字幕改过之后线程立刻转只读——不等服务端的 stale 标志", () => {
  // 关键场景：列表是几秒前拉的，stale 还是 false，但用户刚编辑了一条片段，
  // 任务的 content_revision 已经涨到 4。只信 stale 会让界面继续放行。
  assert.equal(threadReadOnly(thread({ stale: false, content_revision: 3 }), 4), true);
});

test("服务端已经判定 stale 的线程，无论 revision 怎样都只读", () => {
  assert.equal(threadReadOnly(thread({ stale: true }), 3), true);
});

test("没有线程（新对话）不是只读；拿不到任务 revision 时不误判", () => {
  assert.equal(threadReadOnly(null, 3), false);
  assert.equal(threadReadOnly(thread(), null), false);
  assert.equal(threadReadOnly(thread(), undefined), false);
});

test("只读解释里带出版本号，说清楚为什么以及现在怎么办", () => {
  const text = describeReadOnly(thread({ content_revision: 3 }), 5);
  assert.match(text, /第 3 版/);
  assert.match(text, /第 5 版/);
  assert.match(text, /只读/);
  assert.match(text, /新建/);
});

test("线程标签带轮数，旧字幕的线程在列表里就能看出来", () => {
  assert.equal(threadLabel(thread({ message_count: 4 }), 3), "这条视频讲了什么 · 2 轮");
  assert.equal(
    threadLabel(thread({ message_count: 4, content_revision: 2 }), 3),
    "这条视频讲了什么 · 2 轮 · 旧字幕",
  );
  assert.equal(threadLabel(thread({ message_count: 0 }), 3), "这条视频讲了什么");
});

test("保留期文案：没有线程说新对话的规则，快过期时改成小时", () => {
  assert.match(describeRetention(null, 168), /7 天/);
  assert.match(describeRetention(thread({ remaining_seconds: 6 * 3600, expires_soon: true }), 168), /6 小时/);
  assert.match(describeRetention(thread({ remaining_seconds: 7 * 24 * 3600 }), 168), /7 天/);
});

test("删掉当前线程后选剩下的第一条，删光了回到新对话", () => {
  const items = [thread({ id: "a" }), thread({ id: "b" }), thread({ id: "c" })];
  const after = nextThreadAfter(items, "b");
  assert.deepEqual(
    after.items.map((item) => item.id),
    ["a", "c"],
  );
  assert.equal(after.nextId, "a");

  assert.equal(nextThreadAfter([thread({ id: "a" })], "a").nextId, null);
});

test("首次提问隐式建线程：本地没有历史时直接落成两条消息", () => {
  const created = thread({ id: "new-1", message_count: 2 });
  const next = appendTurn(undefined, {
    thread: created,
    user_message: message("user", "这条视频讲了什么", "u1"),
    assistant_message: message("assistant", "主线是…… [00:12]", "a1"),
  });
  assert.equal(next.thread.id, "new-1");
  assert.deepEqual(
    next.messages.map((item) => item.id),
    ["u1", "a1"],
  );
});

test("继续提问时新的一轮接在历史后面，线程对象换成响应里的新值", () => {
  const before = {
    thread: thread({ message_count: 2 }),
    messages: [message("user", "第一问", "u1"), message("assistant", "第一答", "a1")],
  };
  const next = appendTurn(before, {
    thread: thread({ message_count: 4, remaining_seconds: 999 }),
    user_message: message("user", "第二问", "u2"),
    assistant_message: message("assistant", "第二答", "a2"),
  });
  assert.deepEqual(
    next.messages.map((item) => item.id),
    ["u1", "a1", "u2", "a2"],
  );
  assert.equal(next.thread.message_count, 4, "轮数要跟着更新");
  assert.equal(next.thread.remaining_seconds, 999, "续期后的保留期要跟着更新");
  assert.deepEqual(
    before.messages.map((item) => item.id),
    ["u1", "a1"],
    "不得就地修改原数组",
  );
});
