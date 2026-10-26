import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { ProviderSetting } from "@verbatim/contract";
import { createElement, type FunctionComponent } from "react";
import { openPage, untyped } from "../../testing/page";

const page = await openPage();
afterAll(page.close);
// The form's notes measure themselves (展开全部); in a page without layout there is nothing to see.
const scope = globalThis as { ResizeObserver?: unknown };
scope.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
afterAll(() => {
  delete scope.ResizeObserver;
});
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ProvidersSection } = (await import(untyped("./Providers.tsx"))) as {
  ProvidersSection: FunctionComponent;
};
// The dialog every signed-in page has around it, for an expired session.
const { SessionExpiredDialog, clearSessionExpired } = (await import(
  untyped("../../components/status.tsx")
)) as {
  SessionExpiredDialog: FunctionComponent<{ onSignIn: () => void }>;
  clearSessionExpired: () => void;
};

// linkedom answers null for the `type` of an <input> that has no such attribute; browsers say
// "text", and React only listens to typing in inputs whose type it knows.
{
  const input = page.document.createElement("input");
  Object.defineProperty(Object.getPrototypeOf(input), "type", {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute("type") || "text";
    },
  });
}

// Where the focus is, which linkedom does not keep; and what kind of pointer the person holds.
let focused: Element | null = null;
{
  const element = (page.window as unknown as { HTMLElement: { prototype: { focus(): void } } })
    .HTMLElement.prototype;
  element.focus = function (this: Element) {
    focused = this;
  };
}
let finePointer = false;
{
  const scope = globalThis as unknown as { matchMedia: (query: string) => { matches: boolean } };
  const matchMedia = scope.matchMedia;
  scope.matchMedia = (query: string) =>
    query.includes("pointer: fine")
      ? { ...matchMedia(query), matches: finePointer }
      : matchMedia(query);
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(async () => {
  // Nothing left for the next test or file: the toasts (one module for every page) time out.
  await page.settle(() => jest.advanceTimersByTime(20_000));
  await page.settle(clearSessionExpired);
  jest.useRealTimers();
  globalThis.fetch = realFetch;
  focused = null;
  finePointer = false;
});
/** A moment passing: the query cache tells the page about new data on a timer. */
const moment = () => page.elapse(16, (step) => jest.advanceTimersByTime(step));

/** One request to the provider endpoints, held open until the test answers it. */
type Call = {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
  /** Whether the page gave the request up (closed panel, 取消). */
  aborted: () => boolean;
  answer: (body: unknown, status?: number) => Promise<void>;
};

/**
 * The settings API as the page sees it: the stored settings at once, everything else when the
 * test answers. `deaf`: an aborted request is answered all the same, as when the answer was
 * already on its way back; otherwise it fails the way `fetch` does.
 */
function server(stored: ProviderSetting[] = [], { deaf = false } = {}) {
  const calls: Call[] = [];
  let reads = 0;
  globalThis.fetch = ((input: string, init: RequestInit = {}) => {
    const path = new URL(String(input), "http://verbatim.test").pathname;
    const method = init.method ?? "GET";
    if (method === "GET" && path === "/api/settings/providers") {
      reads += 1;
      return Promise.resolve(Response.json({ slots: stored }));
    }
    return new Promise<Response>((resolve, reject) => {
      const signal = init.signal ?? undefined;
      if (!deaf)
        signal?.addEventListener("abort", () => reject(new DOMException("gone", "AbortError")));
      calls.push({
        method,
        path,
        body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
        aborted: () => signal?.aborted ?? false,
        async answer(body, status = 200) {
          await page.settle(() => resolve(Response.json(body, { status })));
          await moment();
        },
      });
    });
  }) as unknown as typeof fetch;
  return {
    calls,
    /** How many times the page has asked for the stored settings. */
    reads: () => reads,
    /** What the stored settings are from now on, as another tab may have changed them. */
    store(next: ProviderSetting[]) {
      stored = next;
    },
    /** The requests of one kind, oldest first: `"POST …/asr_primary/test"`. */
    sent: (method: string, tail: string) =>
      calls.filter((call) => call.method === method && call.path.endsWith(tail)),
  };
}

const setting = (
  slot: ProviderSetting["slot"],
  over: Partial<ProviderSetting>,
): ProviderSetting => ({
  slot,
  provider: "dashscope",
  baseUrl: null,
  model: "qwen-audio-3.1-asr-flash",
  speakers: false,
  refused: null,
  keyHint: "7Q2k",
  updatedAt: "2026-10-01T00:00:00.000Z",
  ...over,
});

const text = (node: Element | null | undefined) =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();

/** The settings page's 服务商 part, with what a person can do to it. */
async function openSettings() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await page.mount(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ProvidersSection),
      createElement(SessionExpiredDialog, { onSignIn() {} }),
    ),
  );
  await moment();
  const root = view.container;
  const sheet = () => root.querySelector("dialog.sheet[open]");
  const need = <T extends Element>(found: T | null | undefined, what: string): T => {
    if (!found) throw new Error(`the page has no ${what}`);
    return found;
  };
  const field = (name: "url" | "key" | "model") =>
    need(sheet()?.querySelector<HTMLInputElement>(`[id$="-${name}"]`), `${name} field`);
  /** A button by its words, or by its name where it is only an icon. */
  const button = (label: string, within: Element | null = sheet()) =>
    need(
      [...(within?.querySelectorAll("button") ?? [])].find(
        (b) => text(b) === label || b.getAttribute("aria-label") === label,
      ),
      `button 「${label}」`,
    );
  /** A part of the page by its heading (语音识别, 写笔记的模型). */
  const block = (title: string) =>
    [...root.querySelectorAll(".settings-block")].find(
      (b) => text(b.querySelector("h2")) === title,
    );
  /** A row by what it says, or the one row of a block by the block's name (写笔记的模型). */
  const row = (title: string) =>
    need(
      block(title)?.querySelector(".group-row") ??
        [...root.querySelectorAll(".group-row")].find((r) => text(r).includes(title)),
      `row 「${title}」`,
    );
  /** The speech list's rows, top to bottom. */
  const speechRows = () =>
    [...(block("语音识别")?.querySelectorAll(".group-row") ?? [])].map((r) => text(r));
  return {
    /** Whether the page has stopped to ask for a new sign-in. */
    asksToSignIn: () =>
      [...root.querySelectorAll("dialog.dialog[open]")].some((d) => text(d).includes("重新登录")),
    /** The title of the panel that is open; null when none is. */
    panel: () => (sheet() ? text(sheet()?.querySelector("h2")) : null),
    /** What the list says about a slot. */
    row: (title: string) => text(row(title)),
    speechRows,
    open: (title: string) => page.fire(row(title), "click"),
    /** A button on the page itself, outside any panel (再加一家, 调换先后). */
    pageHas: (label: string) =>
      [...root.querySelectorAll("button")].some((b) => !b.closest("dialog") && text(b) === label),
    pagePress: (label: string) =>
      page.fire(
        need(
          [...root.querySelectorAll("button")].find(
            (b) => !b.closest("dialog") && text(b) === label,
          ),
          `button 「${label}」`,
        ),
        "click",
      ),
    /**
     * Types or pastes into a field, as the browser reports it to React: the element's own setter,
     * past the one React wraps around it to tell its writes from the person's.
     */
    async type(name: "url" | "key" | "model", value: string) {
      const input = field(name);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(
        input,
        value,
      );
      await page.fire(input, "input");
    },
    /** Picks a vendor in the catalog, going there with 换一家 from the form if need be. */
    async choose(vendorId: string) {
      const back = [...(sheet()?.querySelectorAll("button") ?? [])].find(
        (b) => text(b) === "换一家",
      );
      if (back) await page.fire(back, "click");
      await page.fire(
        need(sheet()?.querySelector(`[data-vendor="${vendorId}"]`), `vendor ${vendorId}`),
        "click",
      );
    },
    /** The vendors the catalog offers, by id, in order. */
    catalog: () =>
      [...(sheet()?.querySelectorAll("[data-vendor]") ?? [])].map((b) =>
        b.getAttribute("data-vendor"),
      ),
    /** The tags beside the chosen vendor on the form. */
    chosenTags: () =>
      [...(sheet()?.querySelectorAll(".vendor-chosen .tag") ?? [])].map((t) => text(t)),
    /** What the catalog says about one vendor. */
    catalogRow: (vendorId: string) => text(sheet()?.querySelector(`[data-vendor="${vendorId}"]`)),
    /** The line under the chosen vendor when both speech places would be the same vendor. */
    sameVendorNote: () =>
      sheet()?.querySelector(".vendor-same") ? text(sheet()?.querySelector(".vendor-same")) : null,
    /** Whether the form shows a field for the API's address. */
    hasUrlField: () => sheet()?.querySelector('[id$="-url"]') != null,
    value: (name: "url" | "key" | "model") => field(name).value,
    /** The key field as the browser classes it, and the grey words in it while it is empty. */
    keyField: () => ({
      type: field("key").getAttribute("type"),
      placeholder: field("key").getAttribute("placeholder") ?? "",
    }),
    /** Whether what was typed as the key shows as dots. */
    keyHidden: () => field("key").classList.contains("key-masked"),
    has: (label: string) =>
      [...(sheet()?.querySelectorAll("button") ?? [])].some((b) => text(b) === label),
    press: (label: string) => page.fire(button(label), "click"),
    save: () => page.fire(need(sheet()?.querySelector("form"), "form"), "submit"),
    /** Whether the fields can be typed into (they cannot while a request is running). */
    editable: () => !sheet()?.querySelector("fieldset")?.hasAttribute("disabled"),
    /** What the form says under its fields; null when it says nothing. */
    note: () => (sheet()?.querySelector(".note") ? text(sheet()?.querySelector(".note")) : null),
    closeButton: () => need(sheet()?.querySelector(".sheet-close"), "close button"),
    /** Closes with the × and answers the question that follows a typed key with 「关闭」. */
    async closeAnyway() {
      await page.fire(need(sheet()?.querySelector(".sheet-close"), "close button"), "click");
      await page.fire(button("关闭", root.querySelector("dialog.dialog[open]")), "click");
    },
  };
}

const passed = { ok: true, modelMissing: false };

test("a test still running when its panel was closed neither saves nor closes the next panel", async () => {
  // Deaf: the provider's answer is already on its way when the person gives up.
  const api = server([], { deaf: true });
  const settings = await openSettings();
  await settings.pagePress("添加语音识别服务");
  await settings.choose("siliconflow");
  await settings.type("key", "sk-first-0123456789abcd");
  await settings.type("model", "FunAudioLLM/SenseVoiceSmall");
  await settings.save();
  const [running] = api.sent("POST", "/asr_primary/test");
  expect(running?.aborted()).toBe(false);

  await settings.closeAnyway();
  expect(settings.panel()).toBeNull();
  // The browser is told to drop the request, not merely ignored when it answers.
  expect(running?.aborted()).toBe(true);

  await settings.open("写笔记的模型");
  await settings.choose("deepseek");
  await settings.type("key", "sk-second-being-typed");
  await running?.answer(passed);

  expect(api.sent("PUT", "/asr_primary")).toEqual([]);
  expect(settings.panel()).toBe("写笔记的模型");
  expect(settings.value("key")).toBe("sk-second-being-typed");
});

test("取消 stops a running test and gives the form back as it was typed", async () => {
  const api = server([], { deaf: true });
  const settings = await openSettings();
  await settings.pagePress("添加语音识别服务");
  await settings.choose("siliconflow");
  await settings.type("key", "sk-first-0123456789abcd");
  await settings.type("model", "FunAudioLLM/SenseVoiceSmall");
  expect(settings.has("取消")).toBe(false);

  await settings.save();
  expect(settings.editable()).toBe(false);
  await settings.press("取消");
  const [first] = api.sent("POST", "/asr_primary/test");
  expect(first?.aborted()).toBe(true);
  expect(settings.editable()).toBe(true);
  expect(settings.has("取消")).toBe(false);
  expect(settings.value("key")).toBe("sk-first-0123456789abcd");
  expect(settings.value("model")).toBe("FunAudioLLM/SenseVoiceSmall");

  // The cancelled test answering late changes nothing, also while the next one is running.
  await settings.press("测试");
  expect(settings.editable()).toBe(false);
  await first?.answer(passed);
  expect(api.sent("PUT", "/asr_primary")).toEqual([]);
  expect(settings.editable()).toBe(false);
  expect(settings.note()).toBeNull();

  const [, second] = api.sent("POST", "/asr_primary/test");
  await second?.answer(passed);
  expect(settings.note()).toContain("测试通过");
  expect(settings.editable()).toBe(true);
});

test("a save that passed its test is written and closes its own panel", async () => {
  const api = server();
  const settings = await openSettings();
  await settings.pagePress("添加语音识别服务");
  await settings.choose("siliconflow");
  await settings.type("key", "sk-first-0123456789abcd");
  await settings.type("model", "FunAudioLLM/SenseVoiceSmall");
  await settings.save();
  await api.sent("POST", "/asr_primary/test")[0]?.answer(passed);
  const [put] = api.sent("PUT", "/asr_primary");
  expect(put?.body).toEqual({
    provider: "siliconflow",
    baseUrl: null,
    model: "FunAudioLLM/SenseVoiceSmall",
    apiKey: "sk-first-0123456789abcd",
  });
  await put?.answer({
    slots: [
      setting("asr_primary", { provider: "siliconflow", model: "FunAudioLLM/SenseVoiceSmall" }),
    ],
  });
  expect(settings.panel()).toBeNull();
});

test("a write that ends after its panel was closed shows in the list and leaves the next panel alone", async () => {
  const stored = setting("llm", { provider: "siliconflow", model: "Qwen/Qwen3-8B" });
  const api = server([stored]);
  const settings = await openSettings();
  await settings.pagePress("添加语音识别服务");
  await settings.choose("siliconflow");
  await settings.type("key", "sk-first-0123456789abcd");
  await settings.type("model", "FunAudioLLM/SenseVoiceSmall");
  await settings.save();
  await api.sent("POST", "/asr_primary/test")[0]?.answer(passed);
  // The write is on its way; the person does not wait for it.
  await settings.closeAnyway();
  await settings.open("写笔记的模型");
  const saved = setting("asr_primary", {
    provider: "siliconflow",
    model: "FunAudioLLM/SenseVoiceSmall",
  });
  await api.sent("PUT", "/asr_primary")[0]?.answer({ slots: [saved, stored] });
  expect(settings.speechRows()).toEqual(["硅基流动····7Q2k · FunAudioLLM/SenseVoiceSmall先用"]);
  expect(settings.panel()).toBe("写笔记的模型");

  // The same for a delete.
  await settings.press("删除");
  await settings.press("删除配置");
  await page.fire(settings.closeButton(), "click");
  // With 先用 stored, the next speech service goes to 兜底.
  await settings.pagePress("再加一家");
  await api.sent("DELETE", "/llm")[0]?.answer({ slots: [saved] });
  expect(settings.row("写笔记的模型")).toContain("未配置");
  expect(settings.panel()).toBe("语音识别 · 兜底");
});

test("the key is not a password field, and stays hidden until the eye is pressed", async () => {
  server([setting("asr_primary", {})]);
  const settings = await openSettings();
  await settings.open("先用");
  // To a password field the browser offers the login password, and asks to save the key as one.
  expect(settings.keyField().type).not.toBe("password");
  // Nothing typed: the words about the stored key are not hidden with it.
  expect(settings.keyField().placeholder).toContain("····7Q2k");
  expect(settings.keyHidden()).toBe(false);

  await settings.type("key", "sk-first-0123456789abcd");
  expect(settings.keyHidden()).toBe(true);
  await settings.press("显示 Key");
  expect(settings.keyHidden()).toBe(false);
  await settings.press("隐藏 Key");
  expect(settings.keyHidden()).toBe(true);
});

test("a session that ran out brings up the sign-in dialog, not only a sentence in the form", async () => {
  const api = server([setting("asr_primary", {})]);
  const settings = await openSettings();
  await settings.open("先用");
  await settings.press("测试");
  expect(settings.asksToSignIn()).toBe(false);
  await api
    .sent("POST", "/asr_primary/test")[0]
    ?.answer({ error: { code: "unauthorized", message: "未登录" } }, 401);
  expect(settings.asksToSignIn()).toBe(true);
  // What was typed is still there for after signing in.
  expect(settings.panel()).toBe("语音识别 · 先用");
});

test("a failed test names the listed vendor, and the address only under 「其他」", async () => {
  const api = server();
  const settings = await openSettings();
  await settings.open("写笔记的模型");
  await settings.choose("deepseek");
  await settings.type("key", "sk-good-0123456789abcd");
  await settings.type("model", "deepseek-chat");
  await settings.press("测试");
  await api.sent("POST", "/llm/test")[0]?.answer({ ok: false, reason: "unreachable" });
  expect(settings.note()).toBe("测试失败：连不上 DeepSeek");

  await settings.choose("other");
  await settings.type("url", "https://api.example.com/v1");
  await settings.type("model", "gpt-x");
  // DeepSeek's key stays with DeepSeek: another address gets its own.
  await settings.type("key", "sk-gateway-0123456789abcd");
  await settings.press("测试");
  await api.sent("POST", "/llm/test")[1]?.answer({ ok: false, reason: "unreachable" });
  expect(settings.note()).toBe("测试失败：连不上接口地址");
});

test("looking at another vendor and coming back finds the address and model as they were typed", async () => {
  server();
  const settings = await openSettings();
  await settings.open("写笔记的模型");
  await settings.choose("other");
  await settings.type("url", "https://gateway.example.com/v1");
  await settings.type("model", "my-model");
  await settings.choose("deepseek");
  expect(settings.value("model")).toBe("");
  await settings.type("model", "deepseek-chat");
  await settings.choose("other");
  expect(settings.value("url")).toBe("https://gateway.example.com/v1");
  expect(settings.value("model")).toBe("my-model");
  await settings.choose("deepseek");
  expect(settings.value("model")).toBe("deepseek-chat");
});

test("a vendor's key already stored in another slot is offered instead of asked for again", async () => {
  const api = server([
    setting("asr_primary", { provider: "siliconflow", model: "FunAudioLLM/SenseVoiceSmall" }),
    setting("asr_backup", { keyHint: "9fA1" }),
  ]);
  const settings = await openSettings();
  await settings.open("写笔记的模型");
  // The 兜底 slot has 百炼's key.
  await settings.choose("dashscope");
  expect(settings.keyField().placeholder).toBe("留空则沿用 ····9fA1（语音识别 · 兜底）");
  await settings.type("model", "qwen-plus");
  await settings.press("测试");
  expect(api.sent("POST", "/llm/test")[0]?.body).toEqual({
    provider: "dashscope",
    baseUrl: null,
    model: "qwen-plus",
    keyFrom: "asr_backup",
  });
  await api.sent("POST", "/llm/test")[0]?.answer(passed);

  // A key typed here is the one that counts: no other slot is named beside it.
  await settings.type("key", "sk-typed-0123456789abcd");
  await settings.press("测试");
  expect(api.sent("POST", "/llm/test")[1]?.body).toEqual({
    provider: "dashscope",
    baseUrl: null,
    model: "qwen-plus",
    apiKey: "sk-typed-0123456789abcd",
  });
  await api.sent("POST", "/llm/test")[1]?.answer(passed);

  // A vendor no slot has a key for is asked for one, as before.
  await settings.type("key", "");
  await settings.choose("deepseek");
  expect(settings.keyField().placeholder).toBe("API Key");
  await settings.type("model", "deepseek-chat");
  await settings.press("测试");
  expect(settings.note()).toContain("请填写 Key");
  expect(api.sent("POST", "/llm/test")).toHaveLength(2);
});

test("a slot that still has its own key for the vendor keeps it and names no other slot", async () => {
  const api = server([
    setting("asr_primary", { keyHint: "7Q2k" }),
    setting("asr_backup", { keyHint: "9fA1" }),
  ]);
  const settings = await openSettings();
  await settings.open("先用");
  expect(settings.keyField().placeholder).toBe("已保存 ····7Q2k，留空则沿用");
  await settings.press("测试");
  expect(api.sent("POST", "/asr_primary/test")[0]?.body).toEqual({
    provider: "dashscope",
    baseUrl: null,
    model: "qwen-audio-3.1-asr-flash",
    speakers: false,
  });
});

test("an address typed without https:// and a key pasted with blanks around it are sent as meant", async () => {
  const api = server();
  const settings = await openSettings();
  await settings.open("写笔记的模型");
  await settings.choose("other");
  await settings.type("url", "api.example.com/v1");
  await settings.type("model", "gpt-x");
  // Blanks alone are no key at all.
  await settings.type("key", " \t ");
  await settings.press("测试");
  expect(settings.note()).toContain("请填写 Key");
  expect(api.calls).toEqual([]);

  await settings.type("key", "  sk-good-0123456789abcd\t");
  await settings.press("测试");
  expect(api.sent("POST", "/llm/test")[0]?.body).toEqual({
    provider: "openai_compatible",
    baseUrl: "https://api.example.com/v1",
    model: "gpt-x",
    apiKey: "sk-good-0123456789abcd",
  });
});

test("区分说话人 is offered only on 百炼's speech slots, off until turned on, and saved with the slot", async () => {
  const api = server();
  const settings = await openSettings();
  await settings.open("写笔记的模型");
  await settings.choose("dashscope");
  expect(settings.has("区分说话人")).toBe(false);
  await page.fire(settings.closeButton(), "click");

  await settings.pagePress("添加语音识别服务");
  await settings.choose("siliconflow");
  expect(settings.has("区分说话人")).toBe(false);
  await settings.choose("dashscope");
  expect(settings.has("区分说话人")).toBe(true);
  await settings.press("区分说话人");
  await settings.type("key", "sk-first-0123456789abcd");
  await settings.save();
  await api.sent("POST", "/asr_primary/test")[0]?.answer(passed);
  expect(api.sent("PUT", "/asr_primary")[0]?.body).toMatchObject({
    provider: "dashscope",
    speakers: true,
  });
});

test("a speech slot refused the last time it was used says so in the list and in its panel", async () => {
  server([
    setting("asr_primary", {
      refused: {
        detail: "百炼账户欠费：到百炼控制台的费用中心补交后，再重新转录（HTTP 400 Arrearage）",
        at: new Date().toISOString(),
      },
    }),
    setting("asr_backup", { provider: "siliconflow", model: "FunAudioLLM/SenseVoiceSmall" }),
  ]);
  const settings = await openSettings();
  const [primary, backup] = settings.speechRows();
  expect(primary).toContain("被拒：百炼账户欠费：到百炼控制台的费用中心补交后，再重新转录");
  expect(primary).not.toContain("HTTP 400");
  expect(backup).not.toContain("被拒");
  await settings.open("先用");
  expect(settings.note()).toContain("转录时被拒：百炼账户欠费");
});

test("the speech list is in the order transcription uses it, and 调换先后 is there only with two", async () => {
  const primary = setting("asr_primary", {});
  const backup = setting("asr_backup", { provider: "siliconflow", model: "Qwen/Qwen3-ASR-1.7B" });
  const api = server([primary, backup]);
  const settings = await openSettings();
  expect(settings.speechRows()).toEqual([
    "阿里云百炼····7Q2k · qwen-audio-3.1-asr-flash先用",
    "硅基流动····7Q2k · Qwen/Qwen3-ASR-1.7B兜底",
  ]);
  expect(settings.pageHas("再加一家")).toBe(false);

  await settings.pagePress("调换先后");
  expect(api.sent("POST", "/api/settings/providers/swap-speech")).toHaveLength(1);
  // One swap at a time: pressing again while it runs sends nothing more.
  await settings.pagePress("调换中…");
  expect(api.sent("POST", "/api/settings/providers/swap-speech")).toHaveLength(1);
  await api.sent("POST", "/api/settings/providers/swap-speech")[0]?.answer({
    slots: [
      { ...backup, slot: "asr_primary" },
      { ...primary, slot: "asr_backup" },
    ],
  });
  expect(settings.speechRows()).toEqual([
    "硅基流动····7Q2k · Qwen/Qwen3-ASR-1.7B先用",
    "阿里云百炼····7Q2k · qwen-audio-3.1-asr-flash兜底",
  ]);
});

test("with one speech service there is nothing to swap, and 再加一家 fills the empty place", async () => {
  // Stored before deleting 先用 moved 兜底 up: shown as what it is, and 先用 is the one to add.
  server([setting("asr_backup", {})]);
  const settings = await openSettings();
  expect(settings.speechRows()).toEqual(["阿里云百炼····7Q2k · qwen-audio-3.1-asr-flash兜底"]);
  expect(settings.pageHas("调换先后")).toBe(false);
  await settings.pagePress("再加一家");
  expect(settings.panel()).toBe("语音识别 · 先用");
});

test("the speech-only vendors keep their fixed address and are sent without one", async () => {
  const api = server();
  const settings = await openSettings();
  await settings.pagePress("添加语音识别服务");
  // 国内 first, then 海外 ending with an address of one's own.
  expect(settings.catalog()).toEqual([
    "dashscope",
    "siliconflow",
    "volcengine_speech",
    "openai",
    "groq",
    "elevenlabs",
    "other",
  ]);
  await settings.choose("volcengine_speech");
  expect(settings.hasUrlField()).toBe(false);
  expect(settings.has("区分说话人")).toBe(false);
  expect(settings.value("model")).toBe("bigmodel-flash");
  await settings.type("key", "volc-key-0123456789abcd");
  await settings.press("测试");
  expect(api.sent("POST", "/asr_primary/test")[0]?.body).toEqual({
    provider: "volcengine_speech",
    baseUrl: null,
    model: "bigmodel-flash",
    apiKey: "volc-key-0123456789abcd",
  });
  await api.sent("POST", "/asr_primary/test")[0]?.answer(passed);

  // 换一家: the key typed for 火山 is not sent to ElevenLabs; the next vendor starts from its own
  // model and an empty key, and coming back finds 火山's key as it was typed.
  await settings.choose("elevenlabs");
  expect(settings.value("key")).toBe("");
  expect(settings.keyField().placeholder).toBe("API Key");
  expect(settings.hasUrlField()).toBe(false);
  await settings.type("key", "eleven-key-0123456789ab");
  await settings.press("测试");
  expect(api.sent("POST", "/asr_primary/test")[1]?.body).toEqual({
    provider: "elevenlabs",
    baseUrl: null,
    model: "scribe_v2",
    apiKey: "eleven-key-0123456789ab",
  });
  await api.sent("POST", "/asr_primary/test")[1]?.answer(passed);
  await settings.choose("volcengine_speech");
  expect(settings.value("key")).toBe("volc-key-0123456789abcd");
  await settings.choose("elevenlabs");
  expect(settings.value("key")).toBe("eleven-key-0123456789ab");
});

test("the time tag on the form follows the model typed", async () => {
  server();
  const settings = await openSettings();
  await settings.pagePress("添加语音识别服务");
  await settings.choose("openai");
  expect(settings.chosenTags()).toEqual(["分句时间", "未实测"]);
  await settings.type("model", "gpt-4o-transcribe");
  expect(settings.chosenTags()).toEqual(["大致时间", "未实测"]);
});

test("a swap that fails asks for the list again, which may have changed in another tab", async () => {
  const primary = setting("asr_primary", {});
  const api = server([primary, setting("asr_backup", { provider: "siliconflow" })]);
  const settings = await openSettings();
  const before = api.reads();
  // 兜底 was deleted in another tab meanwhile.
  api.store([primary]);
  await settings.pagePress("调换先后");
  await api
    .sent("POST", "/api/settings/providers/swap-speech")[0]
    ?.answer(
      { error: { code: "validation_failed", message: "要先配好两家语音识别，才能调换先后" } },
      400,
    );
  await moment();
  expect(api.reads()).toBe(before + 1);
  expect(settings.speechRows()).toEqual(["阿里云百炼····7Q2k · qwen-audio-3.1-asr-flash先用"]);
  expect(settings.pageHas("再加一家")).toBe(true);
});

test("going between the catalog and the form takes the focus along", async () => {
  server([setting("asr_primary", {})]);
  const settings = await openSettings();
  await settings.open("先用");
  finePointer = true;
  await settings.press("换一家");
  // In the catalog: on the vendor chosen.
  expect(focused?.getAttribute("data-vendor")).toBe("dashscope");
  await settings.choose("siliconflow");
  // On the form, with a mouse: the key is what comes next.
  expect(focused?.id.endsWith("-key")).toBe(true);

  // With a finger, focusing a field brings the keyboard up over the panel: 换一家 instead.
  finePointer = false;
  await settings.press("换一家");
  expect(focused?.getAttribute("data-vendor")).toBe("siliconflow");
  await settings.choose("openai");
  expect(text(focused)).toBe("换一家");
});

test("the catalog says which vendor the other speech place uses, and the form warns when both are one", async () => {
  server([setting("asr_primary", {}), setting("llm", { provider: "siliconflow" })]);
  const settings = await openSettings();
  await settings.pagePress("再加一家");
  expect(settings.catalogRow("dashscope")).toContain("已是先用");
  // The notes model is not a speech place.
  expect(settings.catalogRow("siliconflow")).not.toContain("已是");
  await settings.choose("dashscope");
  expect(settings.sameVendorNote()).toBe(
    "先用和兜底是同一家，欠费或出故障时会一起失败，最好选另一家。",
  );
  await settings.choose("siliconflow");
  expect(settings.sameVendorNote()).toBeNull();
});
