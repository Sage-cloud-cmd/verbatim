// A small Markdown-to-DOM renderer for AI notes: headings, lists, paragraphs, bold and timestamps.
// It only ever creates elements and text nodes, so nothing in the notes can run as HTML.

const inlinePattern = /(\*\*[^*]+\*\*|\[(?:\d{1,2}:)?\d{1,2}:\d{2}\](?:\([^)\s]*\))?)/g;

export type Seek = (ms: number) => void;

export function stampButton(label: string, ms: number, seek: Seek): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "stamp";
  button.textContent = label;
  button.addEventListener("click", () => seek(ms));
  return button;
}

function inline(target: HTMLElement, text: string, seek: Seek): void {
  for (const part of text.split(inlinePattern)) {
    if (!part) continue;
    const stamp = /^\[((?:\d{1,2}:)?\d{1,2}:\d{2})\]/.exec(part);
    if (stamp?.[1]) {
      const seconds = stamp[1].split(":").reduce((total, n) => total * 60 + Number(n), 0);
      target.append(stampButton(stamp[1], seconds * 1000, seek));
    } else if (/^\*\*[^*]+\*\*$/.test(part)) {
      const strong = document.createElement("strong");
      strong.textContent = part.slice(2, -2);
      target.append(strong);
    } else {
      target.append(document.createTextNode(part));
    }
  }
}

export function renderMarkdown(root: HTMLElement, markdown: string, seek: Seek): void {
  root.replaceChildren();
  let list: HTMLElement | null = null;
  for (const line of markdown.split("\n")) {
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const bullet = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
    if (heading?.[1] && heading[2] !== undefined) {
      list = null;
      const node = document.createElement(`h${Math.min(4, heading[1].length + 1)}`);
      inline(node, heading[2], seek);
      root.append(node);
    } else if (bullet?.[1] !== undefined) {
      if (!list) {
        list = document.createElement("ul");
        root.append(list);
      }
      const item = document.createElement("li");
      inline(item, bullet[1], seek);
      list.append(item);
    } else if (line.trim() === "") {
      list = null;
    } else {
      list = null;
      const paragraph = document.createElement("p");
      // Table rows and other structure stay readable as plain lines.
      inline(paragraph, line.replace(/^\s*\|(.*)\|\s*$/, "$1").replaceAll("|", " · "), seek);
      if (!/^[\s·:-]+$/.test(paragraph.textContent ?? "")) root.append(paragraph);
    }
  }
}
