import assert from "node:assert/strict";
import test from "node:test";

import { recordVisit, stepsBackToWorkbench } from "../src/app/navigation.ts";

function atIndex(idx: number): void {
  (globalThis as { window?: unknown }).window = { history: { state: { idx, key: "k" } } };
}

test("后台切过几个分区之后，「返回工作台」一次退到工作台，而不是上一个分区", () => {
  recordVisit(0, "/");
  recordVisit(1, "/admin");
  recordVisit(2, "/admin");
  recordVisit(3, "/admin");
  atIndex(3);
  assert.equal(stepsBackToWorkbench(), -3);
});

test("从工作台点进详情，返回只退一步", () => {
  recordVisit(0, "/");
  recordVisit(1, "/tasks/abc");
  atIndex(1);
  assert.equal(stepsBackToWorkbench(), -1);
});

test("历史里没有工作台（直接打开的详情链接）时不后退，交给调用方新开工作台", () => {
  recordVisit(0, "/tasks/abc");
  atIndex(0);
  assert.equal(stepsBackToWorkbench(), null);
});
