/** AI 笔记阅读排版：正文、对应来源和追问保持在同一个内容块内。 */
import { Fragment, type ReactNode } from "react";

import { Button } from "../components/Button";
import { Timestamp } from "../detail/Timestamp";
import { formatTimecode } from "../detail/format";
import { parseBlocks, type Block, type InlineToken } from "../chat/markdown";
import { noteBlockContext, prepareNoteContent, type NoteContent } from "./notePresentation";
import styles from "./notes.module.css";

type FollowUp = ((text: string) => void) | undefined;

function renderInline(tokens: readonly InlineToken[], keyBase: string): ReactNode[] {
  return tokens.map((token, index) => {
    const key = `${keyBase}.${index}`;
    switch (token.kind) {
      case "text":
        return <Fragment key={key}>{token.text}</Fragment>;
      case "strong":
        return <strong key={key}>{renderInline(token.tokens, key)}</strong>;
      case "code":
        return <code key={key} className={styles.inlineCode}>{token.text}</code>;
      case "time":
        // prepareNoteContent extracts every citation, including those inside bold text.
        return null;
    }
  });
}

function renderLines(lines: readonly InlineToken[][], keyBase: string): ReactNode[] {
  return lines.map((line, index) => (
    <Fragment key={`${keyBase}#${index}`}>
      {index > 0 ? <br /> : null}
      {renderInline(line, `${keyBase}#${index}`)}
    </Fragment>
  ));
}

function ContentTools({ content, onFollowUp }: { content: NoteContent; onFollowUp?: FollowUp }) {
  const canFollowUp = Boolean(onFollowUp && content.context);
  if (!content.references.length && !canFollowUp) return null;
  return (
    <div className={styles.contentTools}>
      {content.references.length > 0 ? (
        <div className={styles.sources} role="group" aria-label="本段来源">
          <span className={styles.sourcesLabel}>来源</span>
          {content.references.map((reference) => (
            <Timestamp
              key={`${reference.start}:${reference.end}`}
              seconds={reference.start}
              density="compact"
              className={styles.sourceTimestamp}
            >
              {reference.end === null ? undefined : `– ${formatTimecode(reference.end)}`}
            </Timestamp>
          ))}
        </div>
      ) : null}
      {canFollowUp ? (
        <Button
          variant="ghost"
          size="sm"
          className={styles.followUp}
          aria-label={`追问：${content.context.slice(0, 60)}`}
          onClick={() => onFollowUp?.(content.context)}
        >
          追问这一点
        </Button>
      ) : null}
    </div>
  );
}

function renderCell(tokens: InlineToken[], key: string): ReactNode {
  const content = prepareNoteContent([tokens]);
  return <>{renderLines(content.lines, key)}<ContentTools content={content} /></>;
}

function renderBlock(block: Block, key: string, onFollowUp: FollowUp): ReactNode {
  switch (block.kind) {
    case "rule":
      return <hr key={key} className={styles.bodyRule} />;
    case "heading": {
      const Tag = (block.level <= 2 ? "h4" : "h5") as "h4" | "h5";
      const content = prepareNoteContent([block.tokens]);
      return (
        <Fragment key={key}>
          <Tag className={styles.bodyHeading}>{renderLines(content.lines, key)}</Tag>
          <ContentTools content={content} />
        </Fragment>
      );
    }
    case "list": {
      const items = block.items.map((item, index) => {
        const content = prepareNoteContent([item]);
        return (
          <li key={`${key}.${index}`}>
            {renderLines(content.lines, `${key}.${index}`)}
            <ContentTools content={content} onFollowUp={onFollowUp} />
          </li>
        );
      });
      return block.ordered
        ? <ol key={key} className={styles.bodyList}>{items}</ol>
        : <ul key={key} className={styles.bodyList}>{items}</ul>;
    }
    case "quote": {
      const content = prepareNoteContent(block.lines);
      return (
        <blockquote key={key} className={styles.bodyQuote}>
          {renderLines(content.lines, key)}
          <ContentTools content={content} onFollowUp={onFollowUp} />
        </blockquote>
      );
    }
    case "table":
      return (
        <div key={key} className={styles.contentBlock}>
          <div className={styles.tableWrap} tabIndex={0} role="group" aria-label="表格">
            <table className={styles.table}>
              <thead>
                <tr>{block.head.map((cell, index) => (
                  <th key={`${key}h${index}`} scope="col">{renderCell(cell, `${key}h${index}`)}</th>
                ))}</tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={`${key}r${rowIndex}`}>
                    {row.map((cell, index) => (
                      <td key={`${key}r${rowIndex}c${index}`}>{renderCell(cell, `${key}r${rowIndex}c${index}`)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ContentTools content={{lines: [], references: [], context: noteBlockContext(block)}} onFollowUp={onFollowUp} />
        </div>
      );
    case "para": {
      const content = prepareNoteContent(block.lines);
      return (
        <div key={key} className={styles.contentBlock}>
          <p className={styles.bodyParagraph}>{renderLines(content.lines, key)}</p>
          <ContentTools content={content} onFollowUp={onFollowUp} />
        </div>
      );
    }
  }
}

export function NoteBody({ markdown, onFollowUp }: { markdown: string; onFollowUp?: FollowUp }) {
  const blocks = parseBlocks(markdown);
  if (blocks.length === 0) {
    return <p className={styles.bodyParagraph}>（这份笔记是空的，重新生成即可）</p>;
  }
  return <div className={styles.body}>{blocks.map((block, index) => renderBlock(block, `b${index}`, onFollowUp))}</div>;
}
