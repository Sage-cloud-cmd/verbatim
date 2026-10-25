import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { TranscriptState } from "@verbatim/contract";
import { progressBlock, type TranscriptInput, transcriptTop, type ViewActions } from "./views";

// Just enough of a DOM for the panel's views: elements, text, attributes, styles and clicks. The
// views never parse HTML, so a tree of plain objects shows exactly what the panel would draw.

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
  dataset: Record<string, string> = {};
  className = "";
  title = "";
  type = "";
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

const clicked: string[] = [];
const actions = new Proxy({} as ViewActions, {
  get: (_, name: string) => () => void clicked.push(name),
});

/** What a list of nodes says, as one string. */
const text = (nodes: Node[]) =>
  (nodes as unknown as FakeElement[]).map((node) => node.textContent).join(" | ");
const elements = (nodes: Node[]) =>
  (nodes as unknown as FakeElement[]).flatMap((node) => [node, ...node.all()]);
const buttons = (nodes: Node[]) => elements(nodes).filter((node) => node.tagName === "button");

const input = (over: Partial<TranscriptInput> = {}): TranscriptInput => ({
  state: { state: "ready" },
  readable: true,
  transcribeAgain: true,
  paragraphs: [],
  problem: null,
  speakersPending: false,
  busy: null,
  stage: null,
  error: null,
  ...over,
});

describe("progress", () => {
  test("the audio being fetched fills the bar as far as the server says, and sweeps while it cannot", () => {
    const known = progressBlock({ state: "fetching", progress: 37 });
    expect(text(known)).toContain("正在获取音频 37%");
    const [fill] = elements(known).filter((node) => node.tagName === "i");
    expect(fill?.style.width).toBe("37%");
    const bar = elements(known).find((node) => node.className === "bar");
    expect(bar?.dataset.indeterminate).toBeUndefined();

    for (const state of [
      { state: "fetching" },
      { state: "fetching", progress: null },
    ] as TranscriptState[]) {
      const unknown = progressBlock(state);
      expect(text(unknown)).toContain("正在获取音频");
      expect(text(unknown)).not.toContain("%");
      expect(elements(unknown).find((node) => node.className === "bar")?.dataset).toEqual({
        indeterminate: "",
      });
    }
  });
});

describe("a transcription again that did not work out", () => {
  const retryFailed = { code: "asr_failed" as const, detail: "百炼没有回答" };

  test("says the text shown is the earlier one, why, and offers to try again", () => {
    clicked.length = 0;
    const nodes = transcriptTop(input({ state: { state: "ready", retryFailed } }), actions);
    expect(text(nodes)).toContain("重新转录没有成功");
    expect(text(nodes)).toContain("语音识别失败");
    expect(text(nodes)).toContain("之前的原文");
    expect(text(nodes)).toContain("百炼没有回答");
    const again = buttons(nodes).find((node) => node.textContent === "再试一次");
    again?.click();
    expect(clicked).toEqual(["retry"]);
  });

  test("a key the provider refused is fixed in settings first", () => {
    const refused = { code: "asr_auth_failed" as const, detail: null };
    const nodes = transcriptTop(
      input({ state: { state: "ready", retryFailed: refused } }),
      actions,
    );
    expect(buttons(nodes).map((node) => node.textContent)).toEqual(["去设置", "重试"]);
  });

  test("nothing is said while the latest transcription is the one shown", () => {
    expect(text(transcriptTop(input(), actions))).not.toContain("重新转录");
  });
});
