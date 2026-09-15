/**
 * 钉住回答正文的解析：`[mm:ss]` 必须变成可跳转的时间戳 token。
 *
 * 回归的缺陷是——回答里的时间点渲染成了普通文字，用户看得见却点不动。
 * 约定第 6 条要求 7 个跳转入口全部走同一个 `<Timestamp>` + `seek()`，
 * 而回答里的时间点能不能被认出来，全靠这一层的识别规则。
 *
 * 这里用的是**真实**的解析模块（chat/markdown.ts），它是纯函数、无 React、
 * 无 DOM，所以 node --test 可以直接加载。
 *
 * 跑法：node --test frontend/tests/*.test.ts（Node 24 原生剥类型，无需构建）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseBlocks,
  parseTimecode,
  tokenizeInline,
  type Block,
  type InlineToken,
} from "../src/chat/markdown.ts";

function times(tokens: readonly InlineToken[]): Array<{ start: number; end: number | null }> {
  const out: Array<{ start: number; end: number | null }> = [];
  for (const token of tokens) {
    if (token.kind === "time") out.push({ start: token.start, end: token.end });
    if (token.kind === "strong") out.push(...times(token.tokens));
  }
  return out;
}

function plain(tokens: readonly InlineToken[]): string {
  return tokens
    .map((token) => {
      if (token.kind === "text") return token.text;
      if (token.kind === "code") return token.text;
      if (token.kind === "strong") return plain(token.tokens);
      return token.raw;
    })
    .join("");
}

test("parseTimecode 认 mm:ss 与 hh:mm:ss，不认别的", () => {
  assert.equal(parseTimecode("01:30"), 90);
  assert.equal(parseTimecode("00:00"), 0);
  assert.equal(parseTimecode("01:02:03"), 3723);
  assert.equal(parseTimecode("120:00"), 7200);
  assert.equal(parseTimecode("90"), null, "只有一段不是时间码");
  assert.equal(parseTimecode("1:2:3:4"), null, "四段不是时间码");
  assert.equal(parseTimecode("aa:bb"), null);
});

test("回答里的 [mm:ss] 变成时间戳 token", () => {
  const tokens = tokenizeInline("他在 [01:30] 改了口径，之后 [1:02:03] 又绕回来。");
  assert.deepEqual(times(tokens), [
    { start: 90, end: null },
    { start: 3723, end: null },
  ]);
});

test("范围形式 [mm:ss - mm:ss] 保留终点，六种分隔符都认", () => {
  for (const dash of ["-", "–", "—", "~", "～", "至"]) {
    const tokens = tokenizeInline(`证据在 [00:10 ${dash} 00:25] 这一段`);
    assert.deepEqual(
      times(tokens),
      [{ start: 10, end: 25 }],
      `分隔符「${dash}」应当被识别为范围`,
    );
  }
});

test("不是时间码的方括号原样保留，不误变成按钮", () => {
  const tokens = tokenizeInline("参考 [注1] 和 [abc:de]。");
  assert.deepEqual(times(tokens), []);
  assert.equal(plain(tokens), "参考 [注1] 和 [abc:de]。");
});

test("粗体里的时间戳照样能点", () => {
  const tokens = tokenizeInline("**结论：[02:15] 他换了论据**");
  assert.deepEqual(times(tokens), [{ start: 135, end: null }]);
  const strong = tokens.find((token) => token.kind === "strong");
  assert.ok(strong, "粗体应当被识别");
});

test("行内代码不被当成别的标记", () => {
  const tokens = tokenizeInline("执行 `npm run build` 就行");
  const code = tokens.find((token) => token.kind === "code");
  assert.ok(code && code.kind === "code");
  assert.equal(code.text, "npm run build");
});

test("块解析：标题 / 无序列表 / 有序列表 / 引用 / 段落", () => {
  const blocks = parseBlocks(
    [
      "## 结论",
      "",
      "他主张两件事。",
      "第二行属于同一段。",
      "",
      "- 第一条证据 [00:30]",
      "- 第二条证据",
      "",
      "1. 先做 A",
      "2. 再做 B",
      "",
      "> 引用一句",
    ].join("\n"),
  );

  const kinds = blocks.map((block: Block) => block.kind);
  assert.deepEqual(kinds, ["heading", "para", "list", "list", "quote"]);

  const [heading, para, bullets, ordered] = blocks;
  assert.ok(heading?.kind === "heading" && heading.level === 2);
  assert.ok(para?.kind === "para" && para.lines.length === 2, "段落内的换行必须保留");
  assert.ok(bullets?.kind === "list" && bullets.ordered === false);
  assert.equal(bullets.items.length, 2);
  assert.deepEqual(times(bullets.items[0] ?? []), [{ start: 30, end: null }]);
  assert.ok(ordered?.kind === "list" && ordered.ordered === true);
  assert.equal(ordered.items.length, 2);
});

test("空回答不产出任何块（调用方据此显示占位文案）", () => {
  assert.deepEqual(parseBlocks(""), []);
  assert.deepEqual(parseBlocks("\n\n   \n"), []);
});

/* ── 表格（T4 加进来的）─────────────────────────────────────────────────
 *
 * 三份总结模板里有两份**直接点名要表格**（会议纪要的「行动项(事项/负责人/时间点)」、
 * 学习笔记的「概念/方法对比表」），通用模板也写着「能用表格就不用段落」。
 * 不认它的后果不是少一个样式，而是一屏 `| 事项 | 负责人 |` 的竖线糊在正文里。
 */

function cells(row: readonly InlineToken[][]): string[] {
  return row.map((cell) => plain(cell));
}

test("表格：表头 + |---| 分隔行 + 数据行", () => {
  const blocks = parseBlocks(
    ["| 事项 | 负责人 | 时间点 |", "| --- | --- | --- |", "| 补索引 | 老王 | 本周五 |"].join("\n"),
  );
  assert.equal(blocks.length, 1);
  const table = blocks[0];
  assert.ok(table?.kind === "table");
  assert.deepEqual(cells(table.head), ["事项", "负责人", "时间点"]);
  assert.equal(table.rows.length, 1);
  assert.deepEqual(cells(table.rows[0] ?? []), ["补索引", "老王", "本周五"]);
});

test("单元格里的时间戳照样是可跳转的 token", () => {
  const blocks = parseBlocks(
    ["| 结论 | 证据 |", "|---|---|", "| 索引失效 | [01:20] |"].join("\n"),
  );
  const table = blocks[0];
  assert.ok(table?.kind === "table");
  assert.deepEqual(times(table.rows[0]?.[1] ?? []), [{ start: 80, end: null }]);
});

test("单元格里的粗体与行内代码也照常生效", () => {
  const blocks = parseBlocks(["| 名称 | 写法 |", "|---|---|", "| **主键** | `PRIMARY KEY` |"].join("\n"));
  const table = blocks[0];
  assert.ok(table?.kind === "table");
  const [name, syntax] = table.rows[0] ?? [];
  assert.ok(name?.some((token) => token.kind === "strong"), "粗体没被识别");
  assert.ok(syntax?.some((token) => token.kind === "code"), "行内代码没被识别");
});

test("对齐语法 :---: 与缺省的首尾竖线都认", () => {
  const blocks = parseBlocks(["名称 | 说明", ":--- | ---:", "A | 甲"].join("\n"));
  const table = blocks[0];
  assert.ok(table?.kind === "table", "没有首尾竖线的表格也要认出来");
  assert.deepEqual(cells(table.head), ["名称", "说明"]);
});

test("行的格子数与表头不一致时补齐成矩形，渲染层不必再判长度", () => {
  const blocks = parseBlocks(
    ["| A | B | C |", "|---|---|---|", "| 1 | 2 |", "| 1 | 2 | 3 | 4 |"].join("\n"),
  );
  const table = blocks[0];
  assert.ok(table?.kind === "table");
  assert.deepEqual(cells(table.rows[0] ?? []), ["1", "2", ""], "缺的格子补空");
  assert.deepEqual(cells(table.rows[1] ?? []), ["1", "2", "3"], "多的格子丢弃");
});

test("转义的 \\| 是竖线本身，不切分单元格", () => {
  const blocks = parseBlocks(["| 记法 | 含义 |", "|---|---|", String.raw`| a \| b | 或 |`].join("\n"));
  const table = blocks[0];
  assert.ok(table?.kind === "table");
  assert.deepEqual(cells(table.rows[0] ?? []), ["a | b", "或"]);
});

test("只有一行竖线的散文不会被误判成表格", () => {
  const blocks = parseBlocks("耗时从 8s | 降到 40ms，靠的是索引。");
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["para"],
    "没有分隔行就不是表格",
  );
});

test("表格前后的段落各自成块，表头不会被上一段吃掉", () => {
  const blocks = parseBlocks(
    ["先看行动项：", "| 事项 | 负责人 |", "| --- | --- |", "| 补索引 | 老王 |", "剩下的下次再说。"].join(
      "\n",
    ),
  );
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["para", "table", "para"],
  );
});

test("表格后面紧跟标题时表格到此为止", () => {
  const blocks = parseBlocks(["| A |", "|---|", "| 1 |", "## 下一节", "正文"].join("\n"));
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["table", "heading", "para"],
  );
});

test("只有表头和分隔行、没有数据行时仍是一张表（不是两段散文）", () => {
  const blocks = parseBlocks(["| 事项 | 负责人 |", "| --- | --- |"].join("\n"));
  const table = blocks[0];
  assert.ok(table?.kind === "table");
  assert.equal(table.rows.length, 0);
});

test("horizontal rules interrupt paragraphs and unordered lists", () => {
  assert.deepEqual(parseBlocks("第一段\n---\n第二段\n\n- 条目\n* * *\n___").map((block) => block.kind),
    ["para", "rule", "para", "list", "rule", "rule"]);
});
