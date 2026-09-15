import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBlocks, tokenizeInline } from "../src/chat/markdown.ts";
import { prepareNoteContent, noteBlockContext } from "../src/notes/notePresentation.ts";

test("citations leave prose intact, retain ranges, and deduplicate nested references", () => {
  const content = prepareNoteContent([tokenizeInline("结论：**采用 MCP [00:18]**，见 [00:18] 和 [01:02–01:08]。")]);
  assert.deepEqual(content.references.map(({start, end}) => [start, end]), [[18, null], [62, 68]]);
  assert.deepEqual(content.lines[0], [
    {kind: "text", text: "结论："},
    {kind: "strong", tokens: [{kind: "text", text: "采用 MCP "}]},
    {kind: "text", text: "，见 "}, {kind: "text", text: " 和 "}, {kind: "text", text: "。"},
  ]);
  assert.equal(content.context, "结论：采用 MCP [00:18]，见 [00:18] 和 [01:02–01:08]。");
});

test("empty or citation-only blocks have no follow-up context", () => {
  assert.equal(prepareNoteContent([tokenizeInline("**[00:18]** [00:18]")]).context, "");
  assert.equal(noteBlockContext({kind: "rule"}), "");
  assert.equal(noteBlockContext({kind: "heading", level: 2, tokens: tokenizeInline("标题")}), "");
});

test("list items have independent citations and follow-up contexts", () => {
  const block = parseBlocks("- 第一项 [00:18]\n- 第二项 [00:39]")[0];
  assert.equal(block?.kind, "list");
  if (block?.kind !== "list") return;
  assert.deepEqual(block.items.map((item) => prepareNoteContent([item]).references[0]?.start), [18, 39]);
  assert.deepEqual(block.items.map((item) => prepareNoteContent([item]).context), ["第一项 [00:18]", "第二项 [00:39]"]);
});

test("table follow-up context preserves headers, cell boundaries and row citations", () => {
  const block = parseBlocks("| 技术 | 用途 |\n| --- | --- |\n| MCP [00:18] | 索引 |\n| LSP [00:39] | 分析 |")[0];
  assert.ok(block);
  assert.equal(noteBlockContext(block), "技术 | 用途\nMCP [00:18] | 索引\nLSP [00:39] | 分析");
});

test("inline code timestamps remain literal and different ranges stay distinct", () => {
  const content = prepareNoteContent([tokenizeInline("`[00:18]` [00:18] [00:18–00:30] [00:18–00:30]")]);
  assert.deepEqual(content.references.map(({start, end}) => [start, end]), [[18, null], [18, 30]]);
  assert.deepEqual(content.lines[0]?.[0], {kind: "code", text: "[00:18]"});
});
