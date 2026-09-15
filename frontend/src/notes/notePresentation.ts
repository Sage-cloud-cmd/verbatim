import type { Block, InlineToken } from "../chat/markdown";

export type NoteReference = Extract<InlineToken, { kind: "time" }>;
export interface NoteContent {
  lines: InlineToken[][];
  references: NoteReference[];
  /** Content only, with original citations; never includes the controls' labels. */
  context: string;
}

function inlineText(tokens: readonly InlineToken[]): string {
  return tokens.map((token) => {
    if (token.kind === "strong") return inlineText(token.tokens);
    return token.kind === "time" ? token.raw : token.text;
  }).join("");
}

/** Keep citations attached to their paragraph/item/cell while moving them out of prose. */
export function prepareNoteContent(lines: readonly (readonly InlineToken[])[]): NoteContent {
  const references: NoteReference[] = [];
  const seen = new Set<string>();
  const strip = (tokens: readonly InlineToken[]): InlineToken[] => tokens.flatMap((token): InlineToken[] => {
    if (token.kind === "time") {
      const key = `${token.start}:${token.end}`;
      if (!seen.has(key)) {
        seen.add(key);
        references.push(token);
      }
      return [];
    }
    if (token.kind === "strong") {
      const tokens = strip(token.tokens);
      return inlineText(tokens).trim() ? [{ kind: "strong", tokens }] : [];
    }
    return [token];
  });
  const cleanLines = lines.map(strip);
  const hasContent = cleanLines.some((line) => inlineText(line).trim());
  return {
    lines: cleanLines,
    references,
    context: hasContent ? lines.map(inlineText).join("\n").trim() : "",
  };
}

export function noteBlockContext(block: Block): string {
  switch (block.kind) {
    case "rule":
    case "heading":
      return "";
    case "para":
    case "quote":
      return prepareNoteContent(block.lines).context;
    case "list":
      return block.items.map((item) => prepareNoteContent([item]).context).filter(Boolean).join("\n");
    case "table": {
      const rows = [block.head, ...block.rows];
      if (!rows.some((row) => row.some((cell) => prepareNoteContent([cell]).context))) return "";
      return rows.map((row) => row.map(inlineText).join(" | ")).join("\n");
    }
  }
}
