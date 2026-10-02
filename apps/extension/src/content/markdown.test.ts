import { afterAll, beforeAll, expect, test } from "bun:test";
import { renderMarkdown } from "./markdown";

// Just enough of a DOM for the renderer: elements, text nodes, attributes and click listeners.
// The renderer never parses HTML, so a tree of plain objects shows exactly what it built.

class FakeText {
  constructor(public data: string) {}
  get textContent(): string {
    return this.data;
  }
}

class FakeElement {
  children: (FakeElement | FakeText)[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, ((event: unknown) => void)[]>();
  style: Record<string, string> = {};
  className = "";
  title = "";
  href?: string;
  type = "";
  checked = false;
  disabled = false;
  constructor(public tagName: string) {}
  get textContent(): string {
    return this.children.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.children = [new FakeText(value)];
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  append(...nodes: (FakeElement | FakeText | string)[]): void {
    for (const node of nodes)
      this.children.push(typeof node === "string" ? new FakeText(node) : node);
  }
  appendChild<T extends FakeElement | FakeText>(node: T): T {
    this.children.push(node);
    return node;
  }
  replaceChildren(...nodes: (FakeElement | FakeText)[]): void {
    this.children = [];
    this.append(...nodes);
  }
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  blur(): void {}
  click(): void {
    for (const listener of this.listeners.get("click") ?? [])
      listener({ isTrusted: true, detail: 0 });
  }
  all(): FakeElement[] {
    return this.children.flatMap((child) =>
      child instanceof FakeElement ? [child, ...child.all()] : [],
    );
  }
}

const previous = globalThis.document;
beforeAll(() => {
  globalThis.document = {
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => new FakeText(text),
  } as unknown as Document;
});
afterAll(() => {
  globalThis.document = previous;
});

function render(markdown: string, seek: (ms: number) => void = () => undefined): FakeElement {
  const root = new FakeElement("div");
  renderMarkdown(root as unknown as HTMLElement, markdown, seek);
  return root;
}

test("notes cannot run code: only http(s) and mailto links are live, HTML stays text", () => {
  const root = render(
    "[点我](javascript:alert(1)) [官网](https://example.com) [信](mailto:a@example.com)" +
      " <img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n\n![图](javascript:x)",
  );
  const tags = root.all().map((node) => node.tagName);
  expect(tags).not.toContain("script");
  expect(tags).not.toContain("img");
  const links = root.all().filter((node) => node.tagName === "a");
  expect(links.map((link) => link.href)).toEqual(["https://example.com", "mailto:a@example.com"]);
  for (const link of links) {
    expect(link.attributes.get("target")).toBe("_blank");
    expect(link.attributes.get("rel")).toBe("noopener noreferrer");
  }
  expect(root.textContent).toContain("点我");
  expect(root.textContent).toContain("<img src=x onerror=alert(1)>");
  expect(root.textContent).toContain("<script>alert(1)</script>");
});

test("time marks seek the video to where they start", () => {
  const seeks: number[] = [];
  const root = render(
    "## 第一部分 [00:09 ~ 00:34]\n\n要点 [01:05]，还有 [1:02:03]。\n\n- 见 [03:05](https://www.bilibili.com/video/BV1x?t=185)",
    (ms) => seeks.push(ms),
  );
  const buttons = root.all().filter((node) => node.tagName === "button");
  expect(buttons.map((button) => button.className)).toEqual([
    "stamp-heading",
    "stamp",
    "stamp",
    "stamp",
  ]);
  for (const button of buttons) button.click();
  expect(seeks).toEqual([9_000, 65_000, 3_723_000, 185_000]);
  // A time mark written as a link is a seek button, not a way off the page.
  expect(root.all().filter((node) => node.tagName === "a")).toEqual([]);
});
