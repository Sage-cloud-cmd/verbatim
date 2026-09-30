// Renders notes Markdown as React elements from marked's tokens. No HTML string is ever
// injected: raw HTML in the source shows as text, and only http(s)/mailto links are live.
// `[mm:ss]` timestamps (plain, or as link text) become buttons that seek the player.
import { Lexer, type Token, type Tokens } from "marked";
import { Fragment, type ReactNode, useMemo } from "react";
import { bracketedTimestamp, parseTimestamp } from "../../lib/timestamps";

type Seek = (ms: number) => void;

const safeHref = (href: string) => /^(https?:|mailto:)/i.test(href.trim());

function TimestampButton({ label, ms, onSeek }: { label: string; ms: number; onSeek: Seek }) {
  return (
    <button type="button" className="ts-chip" onClick={() => onSeek(ms)} title={`跳到 ${label}`}>
      {label}
    </button>
  );
}

function textWithTimestamps(text: string, onSeek: Seek, key: string): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(bracketedTimestamp)) {
    const label = match[1] ?? "";
    const ms = parseTimestamp(label);
    if (ms === null || match.index === undefined) continue;
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(
      <TimestampButton key={`${key}-${match.index}`} label={label} ms={ms} onSeek={onSeek} />,
    );
    last = match.index + match[0].length;
  }
  if (parts.length === 0) return text;
  if (last < text.length) parts.push(text.slice(last));
  return <Fragment key={key}>{parts}</Fragment>;
}

function inline(tokens: Token[] | undefined, onSeek: Seek, prefix: string): ReactNode[] {
  return (tokens ?? []).map((token, i) => {
    const key = `${prefix}.${i}`;
    const t = token as Tokens.Generic;
    switch (t.type) {
      case "text": {
        const text = t as Tokens.Text;
        return text.tokens ? (
          <Fragment key={key}>{inline(text.tokens, onSeek, key)}</Fragment>
        ) : (
          <Fragment key={key}>{textWithTimestamps(text.text, onSeek, key)}</Fragment>
        );
      }
      case "escape":
        return <Fragment key={key}>{(t as Tokens.Escape).text}</Fragment>;
      case "strong":
        return <strong key={key}>{inline((t as Tokens.Strong).tokens, onSeek, key)}</strong>;
      case "em":
        return <em key={key}>{inline((t as Tokens.Em).tokens, onSeek, key)}</em>;
      case "del":
        return <del key={key}>{inline((t as Tokens.Del).tokens, onSeek, key)}</del>;
      case "codespan":
        return <code key={key}>{(t as Tokens.Codespan).text}</code>;
      case "br":
        return <br key={key} />;
      case "link": {
        const link = t as Tokens.Link;
        const ms = parseTimestamp(link.text.replace(/^\[|\]$/g, ""));
        if (ms !== null)
          return <TimestampButton key={key} label={link.text} ms={ms} onSeek={onSeek} />;
        if (!safeHref(link.href))
          return <Fragment key={key}>{inline(link.tokens, onSeek, key)}</Fragment>;
        return (
          <a key={key} href={link.href} target="_blank" rel="noopener noreferrer">
            {inline(link.tokens, onSeek, key)}
          </a>
        );
      }
      case "image": {
        const image = t as Tokens.Image;
        return safeHref(image.href) ? (
          <a key={key} href={image.href} target="_blank" rel="noopener noreferrer">
            [图片{image.text ? `：${image.text}` : ""}]
          </a>
        ) : (
          <Fragment key={key}>{image.text}</Fragment>
        );
      }
      case "checkbox":
        return (
          <input
            key={key}
            type="checkbox"
            checked={(t as Tokens.Checkbox).checked}
            readOnly
            disabled
          />
        );
      default:
        return <Fragment key={key}>{t.raw}</Fragment>;
    }
  });
}

function blocks(tokens: Token[], onSeek: Seek, prefix: string): ReactNode[] {
  return tokens.map((token, i) => {
    const key = `${prefix}.${i}`;
    const t = token as Tokens.Generic;
    switch (t.type) {
      case "space":
      case "def":
        return null;
      case "heading": {
        const heading = t as Tokens.Heading;
        // The page title is the <h1>; notes headings start one level below it.
        const level = Math.min(6, heading.depth + 1);
        const Tag = `h${level}` as "h2";
        return <Tag key={key}>{inline(heading.tokens, onSeek, key)}</Tag>;
      }
      case "paragraph":
        return <p key={key}>{inline((t as Tokens.Paragraph).tokens, onSeek, key)}</p>;
      case "text": {
        const text = t as Tokens.Text;
        return (
          <Fragment key={key}>
            {text.tokens
              ? inline(text.tokens, onSeek, key)
              : textWithTimestamps(text.text, onSeek, key)}
          </Fragment>
        );
      }
      case "list": {
        const list = t as Tokens.List;
        const items = list.items.map((item, j) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: list items are positional
          <li key={`${key}.${j}`}>{blocks(item.tokens, onSeek, `${key}.${j}`)}</li>
        ));
        return list.ordered ? (
          <ol key={key} start={list.start === "" ? undefined : list.start}>
            {items}
          </ol>
        ) : (
          <ul key={key}>{items}</ul>
        );
      }
      case "blockquote":
        return (
          <blockquote key={key}>{blocks((t as Tokens.Blockquote).tokens, onSeek, key)}</blockquote>
        );
      case "code":
        return (
          <pre key={key}>
            <code>{(t as Tokens.Code).text}</code>
          </pre>
        );
      case "hr":
        return <hr key={key} />;
      case "checkbox":
        return (
          <input
            key={key}
            type="checkbox"
            checked={(t as Tokens.Checkbox).checked}
            readOnly
            disabled
            aria-label={(t as Tokens.Checkbox).checked ? "已完成" : "未完成"}
          />
        );
      case "table": {
        const table = t as Tokens.Table;
        return (
          <div key={key} className="table-scroll">
            <table>
              <thead>
                <tr>
                  {table.header.map((cell, j) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: table cells are positional
                    <th key={j} style={{ textAlign: cell.align ?? undefined }}>
                      {inline(cell.tokens, onSeek, `${key}.h${j}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, r) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: table rows are positional
                  <tr key={r}>
                    {row.map((cell, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: table cells are positional
                      <td key={j} style={{ textAlign: cell.align ?? undefined }}>
                        {inline(cell.tokens, onSeek, `${key}.${r}.${j}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      default:
        // Raw HTML and anything unknown: show the source text, never interpret it.
        return (
          <p key={key} className="raw">
            {t.raw}
          </p>
        );
    }
  });
}

export function Markdown({ source, onSeek }: { source: string; onSeek: Seek }) {
  const tokens = useMemo(() => Lexer.lex(source, { gfm: true }), [source]);
  return <div className="markdown">{blocks(tokens, onSeek, "m")}</div>;
}
