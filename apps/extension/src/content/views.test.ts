import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { TranscriptState } from "@verbatim/contract";
import {
  progressBlock,
  soFarFoot,
  type TranscriptInput,
  transcriptTop,
  type ViewActions,
} from "./views";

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
  partial: false,
  problem: null,
  speakersPending: false,
  busy: null,
  stage: null,
  error: null,
  info: null,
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

describe("how the transcript came about", () => {
  const info = (over: Partial<NonNullable<TranscriptInput["info"]>> = {}) => ({
    backupBecause: null,
    partialBackup: false,
    gaps: [],
    speakersMissing: null,
    ...over,
  });

  test("made by the backup recognizer: why the primary was left, and the way to settings", () => {
    clicked.length = 0;
    const nodes = transcriptTop(input({ info: info({ backupBecause: "百炼账户欠费" }) }), actions);
    expect(text(nodes)).toContain("这次全部是兜底那家转的（先用的那家没转成）：百炼账户欠费");
    buttons(nodes)
      .find((node) => node.textContent === "去设置")
      ?.click();
    expect(clicked).toEqual(["settings"]);
  });

  test("a backup used for only some stretches says so, not that it made, or even heard, them", () => {
    // It may have recognised nothing there either: then the reason says so itself.
    for (const reason of [
      "百炼响应超时（只有 02:05–04:00 由备用服务识别，其余是主服务识别的）",
      "百炼响应超时（02:05–04:00 兜底那家也没听出文字）",
    ]) {
      const said = text(
        transcriptTop(
          input({ info: info({ backupBecause: reason, partialBackup: true }) }),
          actions,
        ),
      );
      expect(said).toContain(`有几段先用的那家没转成，由兜底那家补上：${reason}`);
      expect(said).not.toContain("由备用服务识别：");
      expect(said).not.toContain("这次是备用服务识别的");
      expect(said).toContain("去设置");
    }
  });

  test("minutes that came back without text are named, a few of them, and voices not told apart say why", () => {
    const gaps = [
      { startMs: 185_000, endMs: 220_000 },
      { startMs: 600_000, endMs: 630_000 },
      { startMs: 3_600_000, endMs: 3_660_000 },
      { startMs: 4_000_000, endMs: 4_010_000 },
    ];
    const said = text(
      transcriptTop(
        input({ info: info({ gaps, speakersMissing: "音频太长，没法区分" }) }),
        actions,
      ),
    );
    expect(said).toContain("有 4 段没识别出文字");
    expect(said).toContain("03:05–03:40、10:00–10:30、1:00:00–1:01:00 等");
    expect(said).not.toContain("1:06:40");
    expect(said).toContain("没有分出说话人：音频太长，没法区分");
  });

  test("a transcript made as asked says nothing more, nor does one still being made", () => {
    const plain = text(transcriptTop(input({ info: info() }), actions));
    expect(plain).not.toContain("备用");
    expect(plain).not.toContain("没识别出");
    expect(plain).not.toContain("说话人");
    // While transcribing again, what is known is about the transcript being replaced.
    const running = transcriptTop(
      input({
        state: { state: "transcribing", progress: 10 },
        info: info({ backupBecause: "超时", gaps: [{ startMs: 0, endMs: 1_000 }] }),
      }),
      actions,
    );
    expect(text(running)).not.toContain("备用");
    expect(text(running)).not.toContain("没识别出");
  });
});

describe("the text recognised so far", () => {
  test("is introduced as such while the rest is recognised, instead of 「原文正在生成」", () => {
    const transcribing: TranscriptState = { state: "transcribing", progress: 40 };
    const reading = transcriptTop(
      input({ state: transcribing, readable: false, paragraphs: null, partial: true }),
      actions,
    );
    expect(text(reading)).toContain("已经识别出来的部分可以先读");
    expect(text(reading)).not.toContain("原文正在生成");
    const nothingYet = transcriptTop(
      input({ state: transcribing, readable: false, paragraphs: null, partial: false }),
      actions,
    );
    expect(text(nothingYet)).toContain("原文正在生成");
  });

  test("stays without a 「正在读取原文」 in front of it while the transcript is on its way", () => {
    const swap = transcriptTop(input({ paragraphs: null, partial: true }), actions);
    expect(text(swap)).not.toContain("正在读取原文");
    // Without it, the wait is said as before.
    expect(text(transcriptTop(input({ paragraphs: null }), actions))).toContain("正在读取原文");
  });

  test("ends with how far it reaches, then with the swap to come", () => {
    const held = { coveredMs: 960_000, durationMs: 36 * 60_000, transcriptRevision: null };
    expect(text(soFarFoot(held, false))).toBe("后面的还在识别…（已出到 16:00，共 36:00）");
    expect(text(soFarFoot({ ...held, durationMs: null }, false))).toBe(
      "后面的还在识别…（已出到 16:00）",
    );
    expect(text(soFarFoot(held, true))).toBe("识别完了，正在换成完整的转录…");
    expect(text(soFarFoot({ ...held, transcriptRevision: 3 }, false))).toBe(
      "识别完了，正在换成完整的转录…",
    );
  });
});
