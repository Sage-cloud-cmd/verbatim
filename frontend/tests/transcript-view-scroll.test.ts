import assert from "node:assert/strict";
import { test } from "node:test";
import { createViewScrollMemory } from "../src/transcript/viewScroll.ts";

test("正文、逐句、章节各自恢复；新视图夹到0不能覆盖离开前的位置", () => {
  const memory = createViewScrollMemory();
  memory.save("transcript", 2405);
  assert.equal(memory.restore("subtitles"), 0);
  memory.save("subtitles", 6500);
  assert.equal(memory.restore("chapters"), 0);
  memory.save("chapters", 0);
  assert.equal(memory.restore("transcript"), 2405);
  assert.equal(memory.restore("subtitles"), 6500);
  assert.equal(memory.restore("chapters"), 0);
});

test("滚回顶部会替换旧位置；不同任务不共享阅读位置", () => {
  const memory = createViewScrollMemory();
  memory.save("transcript", 2400);
  memory.save("transcript", 0);
  assert.equal(memory.restore("transcript"), 0);
  memory.save("transcript", 100);
  assert.equal(createViewScrollMemory().restore("transcript"), 0);
});

test("保留亚像素；负值和非有限滚动值回到顶部", () => {
  const memory = createViewScrollMemory();
  memory.save("transcript", 125.5);
  assert.equal(memory.restore("transcript"), 125.5);
  for (const value of [-10, Number.NaN, Infinity]) {
    memory.save("transcript", value);
    assert.equal(memory.restore("transcript"), 0);
  }
});
