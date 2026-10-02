// AI notes as DOM, from marked's tokens, the way the website's `Markdown.tsx` shows them. It only
// ever creates elements and text nodes: raw HTML in the notes shows as text, and only http(s) and
// mailto links are live. Time marks — `[mm:ss]` and ranges `[mm:ss ~ mm:ss]`, plain or as link
// text — become buttons that seek the page's video to where they start.
import { findTimeMarks, type TimeMark } from "@verbatim/core";
import { Lexer, type Token, type Tokens } from "marked";
import { h } from "./dom";

export type Seek = (ms: number) => void;
/** A range inside a heading reads as part of it; anywhere else a mark is a chip. */
type Place = "heading" | "body";

const safeHref = (href: string) => /^(https?:|mailto:)/i.test(href.trim());

const markLabel = (mark: TimeMark) =>
  mark.end === null ? mark.start : `${mark.start} ~ ${mark.end}`;

/** Text that is one time mark and nothing else, brackets optional: a link's text, say. */
function wholeTimeMark(text: string): TimeMark | null {
  const bracketed = `[${text.trim().replace(/^\[|\]$/g, "")}]`;
  const [mark] = findTimeMarks(bracketed);
  return mark?.length === bracketed.length ? mark : null;
}

/** A timestamp chip; the transcript uses the same one in front of each paragraph. */
export function stampButton(label: string, ms: number, seek: Seek): HTMLButtonElement {
  const node = h("button", { class: "stamp", text: label, title: `跳到 ${label}` });
  node.type = "button";
  node.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    // A mouse click leaves focus on the page, so its own keys (space to pause) keep working.
    if (event.detail > 0) node.blur();
    seek(ms);
  });
  return node;
}

function markButton(mark: TimeMark, place: Place, seek: Seek): HTMLButtonElement {
  if (place !== "heading" || mark.end === null)
    return stampButton(markLabel(mark), mark.startMs, seek);
  const node = h(
    "button",
    { class: "stamp-heading", title: `跳到 ${mark.start}` },
    h("span", { class: "bracket", text: "[", attrs: { "aria-hidden": "true" } }),
    h("span", { class: "time", text: markLabel(mark) }),
    h("span", { class: "bracket", text: "]", attrs: { "aria-hidden": "true" } }),
  );
  node.type = "button";
  node.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    if (event.detail > 0) node.blur();
    seek(mark.startMs);
  });
  return node;
}

function textWithMarks(parent: Node, text: string, seek: Seek, place: Place): void {
  let last = 0;
  for (const mark of findTimeMarks(text)) {
    if (mark.index > last)
      parent.appendChild(document.createTextNode(text.slice(last, mark.index)));
    parent.appendChild(markButton(mark, place, seek));
    last = mark.index + mark.length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

function checkbox(token: Tokens.Checkbox): HTMLInputElement {
  const box = h("input", { attrs: { "aria-label": token.checked ? "已完成" : "未完成" } });
  box.type = "checkbox";
  box.checked = token.checked;
  box.disabled = true;
  return box;
}

function inline(parent: Node, tokens: Token[] | undefined, seek: Seek, place: Place): void {
  for (const token of tokens ?? []) {
    const t = token as Tokens.Generic;
    switch (t.type) {
      case "text": {
        const text = t as Tokens.Text;
        if (text.tokens) inline(parent, text.tokens, seek, place);
        else textWithMarks(parent, text.text, seek, place);
        break;
      }
      case "escape":
        parent.appendChild(document.createTextNode((t as Tokens.Escape).text));
        break;
      case "strong":
      case "em":
      case "del": {
        const node = h(t.type === "strong" ? "strong" : t.type === "em" ? "em" : "del");
        inline(node, (t as Tokens.Strong).tokens, seek, place);
        parent.appendChild(node);
        break;
      }
      case "codespan":
        parent.appendChild(h("code", { text: (t as Tokens.Codespan).text }));
        break;
      case "br":
        parent.appendChild(h("br"));
        break;
      case "link": {
        const link = t as Tokens.Link;
        const mark = wholeTimeMark(link.text);
        if (mark) {
          parent.appendChild(markButton(mark, place, seek));
        } else if (safeHref(link.href)) {
          const anchor = h("a", { attrs: { target: "_blank", rel: "noopener noreferrer" } });
          anchor.href = link.href;
          inline(anchor, link.tokens, seek, place);
          parent.appendChild(anchor);
        } else {
          inline(parent, link.tokens, seek, place);
        }
        break;
      }
      case "image": {
        const image = t as Tokens.Image;
        if (safeHref(image.href)) {
          const anchor = h("a", {
            text: `[图片${image.text ? `：${image.text}` : ""}]`,
            attrs: { target: "_blank", rel: "noopener noreferrer" },
          });
          anchor.href = image.href;
          parent.appendChild(anchor);
        } else {
          parent.appendChild(document.createTextNode(image.text));
        }
        break;
      }
      case "checkbox":
        parent.appendChild(checkbox(t as Tokens.Checkbox));
        break;
      default:
        // Inline HTML and anything unknown: the source text, never interpreted.
        parent.appendChild(document.createTextNode(t.raw));
    }
  }
}

function cell(tag: "th" | "td", value: Tokens.TableCell, seek: Seek): HTMLElement {
  const node = h(tag);
  if (value.align) node.style.textAlign = value.align;
  inline(node, value.tokens, seek, "body");
  return node;
}

function blocks(parent: Node, tokens: Token[], seek: Seek): void {
  for (const token of tokens) {
    const t = token as Tokens.Generic;
    switch (t.type) {
      case "space":
      case "def":
        break;
      case "heading": {
        const heading = t as Tokens.Heading;
        // The panel's title is the video's; notes headings start one level below it.
        const level = Math.min(6, heading.depth + 1) as 2 | 3 | 4 | 5 | 6;
        const node = h(`h${level}`);
        inline(node, heading.tokens, seek, "heading");
        parent.appendChild(node);
        break;
      }
      case "paragraph": {
        const node = h("p");
        inline(node, (t as Tokens.Paragraph).tokens, seek, "body");
        parent.appendChild(node);
        break;
      }
      case "text": {
        const text = t as Tokens.Text;
        if (text.tokens) inline(parent, text.tokens, seek, "body");
        else textWithMarks(parent, text.text, seek, "body");
        break;
      }
      case "list": {
        const list = t as Tokens.List;
        const node = h(list.ordered ? "ol" : "ul");
        if (list.ordered && typeof list.start === "number" && list.start !== 1) {
          node.setAttribute("start", String(list.start));
        }
        for (const item of list.items) {
          const li = h("li");
          blocks(li, item.tokens, seek);
          node.appendChild(li);
        }
        parent.appendChild(node);
        break;
      }
      case "blockquote": {
        const node = h("blockquote");
        blocks(node, (t as Tokens.Blockquote).tokens, seek);
        parent.appendChild(node);
        break;
      }
      case "code":
        parent.appendChild(h("pre", {}, h("code", { text: (t as Tokens.Code).text })));
        break;
      case "hr":
        parent.appendChild(h("hr"));
        break;
      case "checkbox":
        parent.appendChild(checkbox(t as Tokens.Checkbox));
        break;
      case "table": {
        const table = t as Tokens.Table;
        const head = h("tr");
        for (const value of table.header) head.appendChild(cell("th", value, seek));
        const body = h("tbody");
        for (const row of table.rows) {
          const tr = h("tr");
          for (const value of row) tr.appendChild(cell("td", value, seek));
          body.appendChild(tr);
        }
        parent.appendChild(
          h("div", { class: "table-scroll" }, h("table", {}, h("thead", {}, head), body)),
        );
        break;
      }
      default:
        // Raw HTML and anything unknown: show the source text, never interpret it.
        parent.appendChild(h("p", { class: "raw", text: t.raw }));
    }
  }
}

/** Replaces `root`'s content with the rendered notes. */
export function renderMarkdown(root: HTMLElement, markdown: string, seek: Seek): void {
  root.replaceChildren();
  blocks(root, Lexer.lex(markdown, { gfm: true }), seek);
}

/** A time still arriving at the end of a draft: `[00:1`, or a range up to `[00:09 ~ 00:3`. */
const HALF_STAMP =
  /\[\d{0,2}(?::\d{0,2}){0,2}(?:\s*(?:[~～\-–—至到]\s*\d{0,2}(?::\d{0,2}){0,2})?)?$/;

/**
 * A draft cut off mid-word, as the website shows it: a half-written time mark is dropped, and an
 * unclosed `**` or backtick on the last line is removed so the line does not flash as bold or code.
 */
export function tidyDraftTail(draft: string): string {
  const text = draft.replace(HALF_STAMP, "");
  const at = text.lastIndexOf("\n") + 1;
  let line = text.slice(at);
  if (/(^|[^*])\*$/.test(line)) line = line.slice(0, -1);
  const dropLast = (mark: string) => {
    const index = line.lastIndexOf(mark);
    line = line.slice(0, index) + line.slice(index + mark.length);
  };
  if ((line.split("**").length - 1) % 2 === 1) dropLast("**");
  if (!line.trimStart().startsWith("```") && (line.split("`").length - 1) % 2 === 1) dropLast("`");
  return text.slice(0, at) + line;
}
