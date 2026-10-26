// Renders notes Markdown as React elements from marked's tokens. No HTML string is ever
// injected: raw HTML in the source shows as text, and only http(s)/mailto links are live.
// Time marks — `[mm:ss]` and ranges `[mm:ss ~ mm:ss]`, plain or as link text — become buttons
// that seek the player to where they start.
import { Lexer, type Token, type Tokens } from "marked";
import { Fragment, type ReactNode, useMemo } from "react";
import { findTimeMarks, type TimeMark, wholeTimeMark } from "../../lib/timestamps";

type Seek = (ms: number) => void;
/** Where inline content sits. A range after a heading reads as part of it; elsewhere a mark is a chip. */
type Place = "heading" | "body";

const safeHref = (href: string) => /^(https?:|mailto:)/i.test(href.trim());

function TimeMarkButton({ mark, place, onSeek }: { mark: TimeMark; place: Place; onSeek: Seek }) {
  const seek = () => onSeek(mark.startMs);
  const title = `跳到 ${mark.start}`;
  if (place === "heading" && mark.end !== null) {
    return (
      <button type="button" className="ts-heading" onClick={seek} title={title}>
        <span className="ts-bracket" aria-hidden="true">
          [
        </span>
        <span className="ts-time">{mark.label}</span>
        <span className="ts-bracket" aria-hidden="true">
          ]
        </span>
      </button>
    );
  }
  return (
    <button type="button" className="ts-chip" onClick={seek} title={title}>
      {mark.label}
    </button>
  );
}

function textWithTimeMarks(text: string, onSeek: Seek, key: string, place: Place): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const mark of findTimeMarks(text)) {
    if (mark.index > last) parts.push(text.slice(last, mark.index));
    parts.push(
      <TimeMarkButton key={`${key}-${mark.index}`} mark={mark} place={place} onSeek={onSeek} />,
    );
    last = mark.index + mark.length;
  }
  if (parts.length === 0) return text;
  if (last < text.length) parts.push(text.slice(last));
  return <Fragment key={key}>{parts}</Fragment>;
}

function inline(
  tokens: Token[] | undefined,
  onSeek: Seek,
  prefix: string,
  place: Place = "body",
): ReactNode[] {
  return (tokens ?? []).map((token, i) => {
    const key = `${prefix}.${i}`;
    const t = token as Tokens.Generic;
    switch (t.type) {
      case "text": {
        const text = t as Tokens.Text;
        return text.tokens ? (
          <Fragment key={key}>{inline(text.tokens, onSeek, key, place)}</Fragment>
        ) : (
          <Fragment key={key}>{textWithTimeMarks(text.text, onSeek, key, place)}</Fragment>
        );
      }
      case "escape":
        return <Fragment key={key}>{(t as Tokens.Escape).text}</Fragment>;
      case "strong":
        return <strong key={key}>{inline((t as Tokens.Strong).tokens, onSeek, key, place)}</strong>;
      case "em":
        return <em key={key}>{inline((t as Tokens.Em).tokens, onSeek, key, place)}</em>;
      case "del":
        return <del key={key}>{inline((t as Tokens.Del).tokens, onSeek, key, place)}</del>;
      case "codespan":
        return <code key={key}>{(t as Tokens.Codespan).text}</code>;
      case "br":
        return <br key={key} />;
      case "link": {
        const link = t as Tokens.Link;
        const mark = wholeTimeMark(link.text);
        if (mark) return <TimeMarkButton key={key} mark={mark} place={place} onSeek={onSeek} />;
        if (!safeHref(link.href))
          return <Fragment key={key}>{inline(link.tokens, onSeek, key, place)}</Fragment>;
        return (
          <a key={key} href={link.href} target="_blank" rel="noopener noreferrer">
            {inline(link.tokens, onSeek, key, place)}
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

function blocks(tokens: Token[], onSeek: Seek, prefix: string, shift = 1): ReactNode[] {
  return tokens.map((token, i) => {
    const key = `${prefix}.${i}`;
    const t = token as Tokens.Generic;
    switch (t.type) {
      case "space":
      case "def":
        return null;
      case "heading": {
        const heading = t as Tokens.Heading;
        // The page title is the <h1>; notes headings start `shift` levels below it.
        const level = Math.min(6, heading.depth + shift);
        const Tag = `h${level}` as "h2";
        return <Tag key={key}>{inline(heading.tokens, onSeek, key, "heading")}</Tag>;
      }
      case "paragraph":
        return <p key={key}>{inline((t as Tokens.Paragraph).tokens, onSeek, key)}</p>;
      case "text": {
        const text = t as Tokens.Text;
        return (
          <Fragment key={key}>
            {text.tokens
              ? inline(text.tokens, onSeek, key)
              : textWithTimeMarks(text.text, onSeek, key, "body")}
          </Fragment>
        );
      }
      case "list": {
        const list = t as Tokens.List;
        const items = list.items.map((item, j) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: list items are positional
          <li key={`${key}.${j}`}>{blocks(item.tokens, onSeek, `${key}.${j}`, shift)}</li>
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
          <blockquote key={key}>
            {blocks((t as Tokens.Blockquote).tokens, onSeek, key, shift)}
          </blockquote>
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

/**
 * `shift`: how many levels below the page's headings the notes' own start (`#` becomes an `<h2>`
 * by default, under the page's `<h1>`; a page with its own `<h2>` above the notes passes 2).
 */
export function Markdown({
  source,
  onSeek,
  shift = 1,
}: {
  source: string;
  onSeek: Seek;
  shift?: number;
}) {
  const tokens = useMemo(() => Lexer.lex(source, { gfm: true }), [source]);
  return (
    <div className="markdown" data-shift={shift}>
      {blocks(tokens, onSeek, "m", shift)}
    </div>
  );
}
