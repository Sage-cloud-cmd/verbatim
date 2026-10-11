import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mcpTools, type TokenInfo, type TokenKind } from "@verbatim/contract";
import { createElement, type FunctionComponent } from "react";
import { openFormPage } from "../../testing/formPage";
import { untyped } from "../../testing/page";

const page = await openFormPage((ms) => jest.advanceTimersByTime(ms));
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(async () => {
  await page.finish();
  jest.useRealTimers();
});
afterAll(page.close);
const { TokensSection } = (await import(untyped("./Tokens.tsx"))) as {
  TokensSection: FunctionComponent;
};

const TOKEN = "vbt_mcp_3f9a7c2e51b84d06a1c9e7f2";
const info = (id: string, kind: TokenKind): TokenInfo => ({
  id,
  name: `令牌 ${id}`,
  kind,
  start: "vbt_mcp_3f9a",
  createdAt: "2026-10-01T00:00:00.000Z",
  lastUsedAt: null,
});

/** The tokens block of the settings page, for someone who already has `existing`. */
async function openTokens(existing: TokenInfo[] = []) {
  page.api.answer("GET /api/tokens", { json: { tokens: existing } });
  page.api.answer("POST /api/tokens", (body) => ({
    json: { token: TOKEN, info: info("new", (body as { kind: TokenKind }).kind) },
  }));
  const view = await page.show(createElement(TokensSection));
  const button = (label: string, within: Element = view.container) => {
    const found = [...within.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(label),
    );
    if (!found) throw new Error(`no button says 「${label}」`);
    return found;
  };
  const sheet = () => {
    const open = view.container.querySelector<HTMLElement>("dialog.sheet[open]");
    if (!open) throw new Error("no sheet is open");
    return open;
  };
  return {
    ...view,
    sheet,
    sheetOpen: () => view.container.querySelector("dialog.sheet[open]") !== null,
    newButton: () => button("新建"),
    press: (label: string, within?: Element) => page.fire(button(label, within), "click"),
    /** From 新建 to the screen that shows the token once. */
    async create(name = "DeepTutor") {
      await page.fire(button("新建"), "click");
      await page.type(sheet().querySelector("input") as Element, name);
      await page.fire(sheet().querySelector("form") as Element, "submit");
    },
    close: () => page.fire(sheet().querySelector(".sheet-close") as Element, "click"),
    asked: () => view.container.querySelector("dialog.dialog[open]")?.textContent ?? null,
  };
}

test("a new token that was never copied is not thrown away without asking", async () => {
  const tokens = await openTokens();
  await tokens.create();
  expect(tokens.sheet().textContent).toContain(TOKEN);

  await tokens.close();
  expect(tokens.asked()).toContain("令牌只显示这一次");
  expect(tokens.sheet().textContent).toContain(TOKEN);
  // Leaving the page (back, a swipe from the edge) would lose it just the same.
  await tokens.press("取消", tokens.container.querySelector("dialog.dialog[open]") as Element);
  await tokens.leave();
  expect(tokens.path()).toBe("/");
  expect(tokens.asked()).toContain("令牌只显示这一次");
});

test("once the token has been copied the sheet closes without a question", async () => {
  const tokens = await openTokens();
  await tokens.create();
  await tokens.press("复制", tokens.sheet().querySelector(".copy-row") as Element);
  expect(page.clipboard.texts).toEqual([TOKEN]);
  await tokens.close();
  expect(tokens.asked()).toBeNull();
  expect(tokens.sheetOpen()).toBe(false);
});

test("a token that could not be copied says so inside the sheet, which goes on asking", async () => {
  page.clipboard.api = "absent";
  page.clipboard.command = false;
  const tokens = await openTokens();
  await tokens.create();
  for (const label of ["复制", "复制请求头的值"]) {
    await tokens.press(label, tokens.sheet().querySelector(".new-token") as Element);
  }
  // On the buttons themselves, in the token's row and in the steps: a toast would be behind the sheet.
  const said = [...tokens.sheet().querySelectorAll("button")].map((b) => b.textContent);
  expect(said.filter((text) => text?.includes("复制失败"))).toHaveLength(2);
  await tokens.close();
  expect(tokens.asked()).toContain("令牌只显示这一次");
});

test("copying the request header value counts as having the token", async () => {
  const tokens = await openTokens();
  await tokens.create();
  await tokens.press("复制请求头的值");
  expect(page.clipboard.texts).toEqual([`Bearer ${TOKEN}`]);
  await tokens.close();
  expect(tokens.asked()).toBeNull();
});

test("the steps promise as many tools as the server offers", async () => {
  const tokens = await openTokens();
  await tokens.create();
  expect(tokens.sheet().textContent).toContain(`能看到 ${Object.keys(mcpTools).length} 个工具`);
});

const five = (kind: TokenKind) => [1, 2, 3, 4, 5].map((n) => info(`${kind}${n}`, kind));
const posts = () => page.api.calls.filter((call) => call.route === "POST /api/tokens");

test("a kind that is full says so before a name is typed, and the form starts on the other", async () => {
  const tokens = await openTokens(five("mcp"));
  await page.fire(tokens.newButton(), "click");
  const create = () =>
    [...tokens.sheet().querySelectorAll("button")].find((b) => b.textContent === "创建令牌");
  // There is room for an extension token: that is what the form offers first.
  expect(tokens.sheet().textContent).not.toContain("已经有 5 个了");
  expect(create()?.disabled).toBe(false);

  await tokens.press("MCP（AI 工具）", tokens.sheet());
  expect(tokens.sheet().textContent).toContain("MCP（AI 工具）令牌已经有 5 个了");
  expect(create()?.disabled).toBe(true);

  await tokens.press("浏览器扩展", tokens.sheet());
  await page.type(tokens.sheet().querySelector("input") as Element, "Chrome");
  await page.fire(tokens.sheet().querySelector("form") as Element, "submit");
  expect(posts().map((call) => call.body)).toEqual([{ name: "Chrome", kind: "extension" }]);
});

test("with both kinds full, 新建 cannot be pressed and the page says why", async () => {
  const tokens = await openTokens([...five("mcp"), ...five("extension")]);
  expect(tokens.newButton().disabled).toBe(true);
  expect(tokens.container.textContent).toContain("两类都满了");
  const roomy = await openTokens(five("mcp"));
  expect(roomy.newButton().disabled).toBe(false);
  expect(roomy.container.textContent).not.toContain("两类都满了");
});

test("a token created after its form was cancelled is reported, not shown to whoever opens 新建 next", async () => {
  const tokens = await openTokens();
  const answer = page.api.hold("POST /api/tokens");
  await page.fire(tokens.newButton(), "click");
  await page.type(tokens.sheet().querySelector("input") as Element, "DeepTutor");
  await page.fire(tokens.sheet().querySelector("form") as Element, "submit");
  await tokens.press("取消", tokens.sheet());
  expect(tokens.sheetOpen()).toBe(false);

  await answer({ json: { token: TOKEN, info: { ...info("late", "mcp"), name: "DeepTutor" } } });
  expect(tokens.sheetOpen()).toBe(false);
  expect(page.toasts().join()).toContain("令牌「DeepTutor」已经创建");
  expect(page.toasts().join()).toContain("删掉");
  await page.fire(tokens.newButton(), "click");
  expect(tokens.sheet().querySelector("form")).not.toBeNull();
  expect(tokens.sheet().textContent).not.toContain(TOKEN);
});

test("the sheet's own 我已保存 button closes it without a question", async () => {
  const tokens = await openTokens();
  await tokens.create();
  await tokens.press("我已保存，关闭");
  expect(tokens.asked()).toBeNull();
  expect(tokens.sheetOpen()).toBe(false);
});
