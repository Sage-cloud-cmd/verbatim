/**
 * 钉住：点时间戳跳转**不许**改写播放器的折叠偏好。
 *
 * 回归的缺陷是——收起播放器只看文字稿的用户，点一次时间戳跳转，
 * `vt-player-collapsed` 就被写成了「展开」，长期习惯被一次临时动作改掉。
 *
 * 这里用的是**真实**的偏好读写模块（detail/preferences.ts），只把 localStorage
 * 换成内存假件，所以断言的是真的落没落盘，而不是复述一遍实现。
 *
 * 跑法：node --test frontend/tests/*.test.ts（Node 24 原生剥类型，无需构建）。
 */
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";

import {
  PARTITIONED_KEYS,
  readPreference,
  writePreference,
  type PreferenceScope,
} from "../src/detail/preferences.ts";
import { collapsedNow, reduceCollapse } from "../src/player/collapse.ts";

/** 最小 localStorage 假件：只要 getItem / setItem / removeItem。 */
function installStorage(): Map<string, string> {
  const cells = new Map<string, string>();
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (key: string) => (cells.has(key) ? cells.get(key)! : null),
      setItem: (key: string, value: string) => void cells.set(key, String(value)),
      removeItem: (key: string) => void cells.delete(key),
    },
  };
  return cells;
}

const SCOPE: PreferenceScope = "user:u-1";
const KEY = `${PARTITIONED_KEYS.playerCollapsed}:${SCOPE}`;

let cells: Map<string, string>;
beforeEach(() => {
  cells = installStorage();
});

/**
 * 一次页面会话。`revealed` 只活在这里 —— 它对应 DetailPage 的 React state，
 * 新建一个 Session 就等于刷新页面或打开另一条任务的详情页。
 */
class Session {
  revealed = false;

  get collapsed(): boolean {
    return collapsedNow(readPreference(PARTITIONED_KEYS.playerCollapsed, SCOPE) === "1", this.revealed);
  }

  /** DetailPage 里 applyCollapse 的等价物。 */
  private apply(action: Parameters<typeof reduceCollapse>[0]): void {
    const outcome = reduceCollapse(action);
    if (outcome.persist !== null) {
      writePreference(PARTITIONED_KEYS.playerCollapsed, SCOPE, outcome.persist);
    }
    this.revealed = outcome.revealed;
  }

  /** 用户亲手点「展开视频 / 收起视频」。 */
  clickToggle(collapsed: boolean): void {
    this.apply({ type: "user-toggle", collapsed });
  }

  /** 点转录里的时间戳跳转，播放器顺带露出画面。 */
  seekFromTimestamp(): void {
    this.apply({ type: "seek-reveal" });
  }
}

test("用户亲手收起播放器：偏好落盘", () => {
  const page = new Session();
  page.clickToggle(true);
  assert.equal(cells.get(KEY), "1");
  assert.equal(page.collapsed, true);
});

test("点时间戳跳转：画面展开，但偏好一个字节都没动", () => {
  const page = new Session();
  page.clickToggle(true);

  page.seekFromTimestamp();
  assert.equal(page.collapsed, false, "跳转后应当看得见画面");
  assert.equal(cells.get(KEY), "1", "偏好仍然是「收起」——用户从没点过展开");
});

test("跳转后刷新页面：回到用户真正设置的收起态", () => {
  const first = new Session();
  first.clickToggle(true);
  first.seekFromTimestamp();
  assert.equal(first.collapsed, false);

  // 刷新 = 新的一次页面会话，revealed 归零，偏好照旧从 localStorage 读。
  assert.equal(new Session().collapsed, true);
});

test("跳转后打开另一条任务的详情页：同样是收起态", () => {
  const first = new Session();
  first.clickToggle(true);
  first.seekFromTimestamp();

  // 各详情页是独立文档，另开一条任务就是另一次页面会话；
  // 偏好按账号分区（同一个 SCOPE），所以读到的还是那句「收起」。
  const another = new Session();
  assert.equal(another.collapsed, true);
  assert.equal(cells.get(KEY), "1");
});

test("对照：亲手点「展开视频」，刷新后仍然是展开", () => {
  const page = new Session();
  page.clickToggle(true);
  page.clickToggle(false);
  assert.equal(cells.get(KEY), "0");
  assert.equal(new Session().collapsed, false);
});

test("临时展开期间亲手点「收起视频」：表态覆盖临时展开并落盘", () => {
  const page = new Session();
  page.clickToggle(true);
  page.seekFromTimestamp();
  assert.equal(page.collapsed, false);

  page.clickToggle(true);
  assert.equal(page.revealed, false, "用户刚表过态，临时展开必须作废");
  assert.equal(page.collapsed, true);
  assert.equal(cells.get(KEY), "1");
});

test("播放器本来就是展开的：跳转不产生任何写入", () => {
  const page = new Session();
  assert.equal(page.collapsed, false, "默认展开");
  page.seekFromTimestamp();
  assert.equal(cells.has(KEY), false, "没点过按钮就不该有这个键");
});

test("reduceCollapse：只有 user-toggle 会返回要落盘的值", () => {
  assert.deepEqual(reduceCollapse({ type: "seek-reveal" }), { revealed: true, persist: null });
  assert.deepEqual(reduceCollapse({ type: "user-toggle", collapsed: true }), {
    revealed: false,
    persist: "1",
  });
  assert.deepEqual(reduceCollapse({ type: "user-toggle", collapsed: false }), {
    revealed: false,
    persist: "0",
  });
});
