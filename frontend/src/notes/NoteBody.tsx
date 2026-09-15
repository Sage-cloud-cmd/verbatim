/**
 * AI 笔记正文的渲染。
 *
 * 解析复用 `chat/markdown.ts`（纯函数、可单测），**不引第三方 Markdown 库**：
 * 笔记正文是模型生成的，走 `innerHTML` 等于把注入面交给模型。这里全程是
 * React 文本节点，没有一处 `dangerouslySetInnerHTML`。
 *
 * 与回答正文（chat/AnswerBody）用同一个解析器、不同的排版：
 *   · 回答是对话气泡里的短文，字号收在 --fs-support；
 *   · 笔记是右栏的**阅读内容**，正文走 --fs-body，行距更松，标题层级也更明显。
 * 共用的是「时间戳只有一种长相」这条硬约定：`[mm:ss]` 一律渲染成
 * `<Timestamp density="compact">`，点了走 `seek()`。这是全站第 5 个跳转入口，
 * 不许在这里另起一套样式（有契约测试守着）。
 *
 * ── 时间戳留在句子后面，只给开始时间 ─────────────────────────────────
 * 中间有一版把每一块里的时间戳抽出来，汇总成块尾的一行「来源 00:00 00:18 …」。
 * 用户的判断是它错了：读到某一句想跳，视线要在句子和块尾之间来回找对应关系，
 * 而这种对应关系本来就写在原文里——时间戳跟在它所属的那句话后面。
 * 结束时间也去掉了：跳转只需要一个起点，`– 03:12` 这一截既不可点也不提供信息。
 *
 * ── 追问不是每块一颗按钮 ──────────────────────────────────────────────
 * 也不再给每个段落、列表项、表格各挂一颗「追问这一点」：一份笔记里那就是
 * 二三十颗按钮常驻在正文里。改成**选中哪句就问哪句**——选中文字后在选区旁边
 * 浮出一颗按钮（见 NotesPanel 的 useAskSelection），不选就一颗都没有。
 */
import { Fragment, type ReactNode } from "react";

import { Timestamp } from "../detail/Timestamp";
import { parseBlocks, type Block, type InlineToken } from "../chat/markdown";
import { collapseCitations } from "./noteCitations";
import styles from "./notes.module.css";

function renderInline(raw: readonly InlineToken[], keyBase: string): ReactNode[] {
  // 一处内容只留一个时间戳（模型常把整串证据并排列出来），见 noteCitations.ts。
  return collapseCitations(raw).map((token, index) => {
    const key = `${keyBase}.${index}`;
    switch (token.kind) {
      case "text":
        return <Fragment key={key}>{token.text}</Fragment>;
      case "strong":
        return <strong key={key}>{renderInline(token.tokens, key)}</strong>;
      case "code":
        return (
          <code key={key} className={styles.inlineCode}>
            {token.text}
          </code>
        );
      case "time":
        // 只给开始时间：跳转要的就是一个起点。
        return <Timestamp key={key} seconds={token.start} density="compact" />;
    }
  });
}

/** 段落内的单换行保留成 `<br>`：模型常用它分条陈述，折起来会挤成一坨。 */
function renderLines(lines: readonly InlineToken[][], keyBase: string): ReactNode[] {
  return lines.map((line, index) => (
    <Fragment key={`${keyBase}#${index}`}>
      {index > 0 ? <br /> : null}
      {renderInline(line, `${keyBase}#${index}`)}
    </Fragment>
  ));
}

function renderBlock(block: Block, key: string): ReactNode {
  switch (block.kind) {
    case "rule":
      return <hr key={key} className={styles.bodyRule} />;
    case "heading": {
      const Tag = (block.level <= 2 ? "h4" : "h5") as "h4" | "h5";
      return (
        <Tag key={key} className={styles.bodyHeading}>
          {renderInline(block.tokens, key)}
        </Tag>
      );
    }
    case "list": {
      const items = block.items.map((item, index) => (
        <li key={`${key}.${index}`}>{renderInline(item, `${key}.${index}`)}</li>
      ));
      return block.ordered
        ? <ol key={key} className={styles.bodyList}>{items}</ol>
        : <ul key={key} className={styles.bodyList}>{items}</ul>;
    }
    case "quote":
      return (
        <blockquote key={key} className={styles.bodyQuote}>
          {renderLines(block.lines, key)}
        </blockquote>
      );
    case "table":
      return (
        <div key={key} className={styles.tableWrap} tabIndex={0} role="group" aria-label="表格">
          <table className={styles.table}>
            <thead>
              <tr>{block.head.map((cell, index) => (
                <th key={`${key}h${index}`} scope="col">{renderInline(cell, `${key}h${index}`)}</th>
              ))}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={`${key}r${rowIndex}`}>
                  {row.map((cell, index) => (
                    <td key={`${key}r${rowIndex}c${index}`}>
                      {renderInline(cell, `${key}r${rowIndex}c${index}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "para":
      return (
        <p key={key} className={styles.bodyParagraph}>{renderLines(block.lines, key)}</p>
      );
  }
}

export function NoteBody({ markdown }: { markdown: string }) {
  const blocks = parseBlocks(markdown);
  if (blocks.length === 0) {
    return <p className={styles.bodyParagraph}>（这份笔记是空的，重新生成即可）</p>;
  }
  return <div className={styles.body}>{blocks.map((block, index) => renderBlock(block, `b${index}`))}</div>;
}
