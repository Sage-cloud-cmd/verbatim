/**
 * AI 笔记正文的渲染。
 *
 * 解析复用 `chat/markdown.ts`（纯函数、可单测），**不引第三方 Markdown 库**：
 * 笔记正文是模型生成的，走 `innerHTML` 等于把注入面交给模型。这里全程是
 * React 文本节点，没有一处 `dangerouslySetInnerHTML`。
 *
 * 与回答正文（chat/AnswerBody）用同一个解析器、不同的排版：
 *   · 回答是对话气泡里的短文，字号收在 --fs-support；
 *   · 笔记是右栏的**阅读内容**，正文走 --fs-body，行距更松，
 *     标题层级也更明显——目标稿右栏就是一篇能读下去的短文。
 * 共用的是「时间戳只有一种长相」这条硬约定：`[mm:ss]` 一律渲染成
 * `<Timestamp density="compact">`，点了走 `seek()`。这是全站第 5 个跳转入口，
 * 不许在这里另起一套样式（有契约测试守着）。
 */
import { Fragment, type ReactNode } from "react";

import { Button } from "../components/Button";
import { Timestamp } from "../detail/Timestamp";
import { formatTimecode } from "../detail/format";
import { parseBlocks, type Block, type InlineToken } from "../chat/markdown";
import styles from "./notes.module.css";

function renderInline(tokens: readonly InlineToken[], keyBase: string): ReactNode[] {
  return tokens.map((token, index) => {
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
        return (
          <Timestamp key={key} seconds={token.start} density="compact">
            {token.end === null ? undefined : `– ${formatTimecode(token.end)}`}
          </Timestamp>
        );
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
    case "heading": {
      // 面板标题是 h2（PanelHead），笔记自己的大标题由 NotesPanel 渲染成 h3，
      // 所以正文里的层级从 h4 起，读屏软件读出来的大纲不会跳级。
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
      return block.ordered ? (
        <ol key={key} className={styles.bodyList}>
          {items}
        </ol>
      ) : (
        <ul key={key} className={styles.bodyList}>
          {items}
        </ul>
      );
    }
    case "quote":
      return (
        <blockquote key={key} className={styles.bodyQuote}>
          {renderLines(block.lines, key)}
        </blockquote>
      );
    case "table":
      // 三份模板里有两份**直接点名要表格**（会议纪要的行动项、学习笔记的对比表）。
      // 宽表在自己的容器里横向滚动：右栏本身在 375 宽下也绝不许出现横向滚动条。
      return (
        <div key={key} className={styles.tableWrap} tabIndex={0} role="group" aria-label="表格">
          <table className={styles.table}>
            <thead>
              <tr>
                {block.head.map((cell, index) => (
                  <th key={`${key}h${index}`} scope="col">
                    {renderInline(cell, `${key}h${index}`)}
                  </th>
                ))}
              </tr>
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
        <p key={key} className={styles.bodyParagraph}>
          {renderLines(block.lines, key)}
        </p>
      );
  }
}

export function NoteBody({ markdown, onFollowUp }: { markdown: string; onFollowUp?: (text: string) => void }) {
  const blocks = parseBlocks(markdown);
  if (blocks.length === 0) {
    return <p className={styles.bodyParagraph}>（这份笔记是空的，重新生成即可）</p>;
  }
  return (
    <div className={styles.body}>
      {blocks.map((block, index) => (
        <Fragment key={index}>
          {renderBlock(block, `b${index}`)}
          {onFollowUp && block.kind !== "heading" ? (
            <Button size="sm" onClick={(event) => onFollowUp(event.currentTarget.previousElementSibling?.textContent || markdown)}>
              追问这一点
            </Button>
          ) : null}
        </Fragment>
      ))}
    </div>
  );
}
