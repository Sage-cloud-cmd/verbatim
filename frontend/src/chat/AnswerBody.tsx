/**
 * 回答正文的渲染。
 *
 * 解析在 markdown.ts（纯函数、可单测），这里只负责把 token 变成真实元素。
 * 全程走 React 的文本节点，没有一处 `dangerouslySetInnerHTML`——正文是模型
 * 生成的，把它当 HTML 解释就是把注入面交给模型。
 *
 * 时间戳一律用 T1 的 `<Timestamp>`：外观、命中区（≥24×24，粗指针 ≥44×44）
 * 和跳转行为（`seek()`）都由它统一。这是约定第 6 条——回答里的 `[mm:ss]`
 * 和转录正文里的时间戳必须是同一个东西，用户只学一次。
 */
import { Fragment, type ReactNode } from "react";

import { Timestamp } from "../detail/Timestamp";
import { formatTimecode } from "../detail/format";
import { parseBlocks, type Block, type InlineToken } from "./markdown";
import styles from "./chat.module.css";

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

/** 多行块（段落、引用）里保留换行：模型常用单换行分条陈述。 */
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
      return <hr key={key} />;
    case "heading": {
      // 面板里的层级最高只到 h3（面板标题是 h2），再深就用 h4/h5，
      // 保证读屏软件读出来的大纲不会跳级。
      const Tag = (block.level <= 1 ? "h3" : block.level === 2 ? "h4" : "h5") as "h3" | "h4" | "h5";
      return (
        <Tag key={key} className={styles.answerHeading}>
          {renderInline(block.tokens, key)}
        </Tag>
      );
    }
    case "list": {
      const items = block.items.map((item, index) => (
        <li key={`${key}.${index}`}>{renderInline(item, `${key}.${index}`)}</li>
      ));
      return block.ordered ? (
        <ol key={key} className={styles.answerList}>
          {items}
        </ol>
      ) : (
        <ul key={key} className={styles.answerList}>
          {items}
        </ul>
      );
    }
    case "quote":
      return (
        <blockquote key={key} className={styles.answerQuote}>
          {renderLines(block.lines, key)}
        </blockquote>
      );
    case "table":
      // 表格主要出现在 AI 笔记里（会议纪要的行动项、学习笔记的对比表），
      // 回答里少见但不是没有。宽表在自己的容器里横向滚动，
      // 绝不把整条对话撑出横向滚动条。
      return (
        <div key={key} className={styles.answerTableWrap}>
          <table className={styles.answerTable}>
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
        <p key={key} className={styles.answerParagraph}>
          {renderLines(block.lines, key)}
        </p>
      );
  }
}

export function AnswerBody({ text }: { text: string }) {
  const blocks = parseBlocks(text);
  if (blocks.length === 0) {
    return <p className={styles.answerParagraph}>（这次没有返回内容）</p>;
  }
  return <>{blocks.map((block, index) => renderBlock(block, `b${index}`))}</>;
}
