import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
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
const { AccountSection } = (await import(untyped("./Account.tsx"))) as {
  AccountSection: FunctionComponent;
};

const CHANGE = "POST /api/auth/change-password";
const OLD = "plum-kettle-orbit-41";
const NEW = "walnut-ferry-lantern-58";

/** Settings → 账号, with the 修改密码 sheet a press away. */
async function openAccount() {
  page.api.answer("GET /api/me", {
    json: { id: "owner", email: "owner@example.com", name: "阿东", role: "admin" },
  });
  const view = await page.show(createElement(AccountSection));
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
    openSheet: () => page.fire(button("修改密码"), "click"),
    press: (label: string, within: Element = sheet()) => page.fire(button(label, within), "click"),
    /** Types into the three password fields, in order: current, new, new again. */
    async fill(current: string, next: string, repeat = next) {
      const fields = [...sheet().querySelectorAll('input[type="password"]')];
      for (const [i, text] of [current, next, repeat].entries()) {
        await page.type(fields[i] as Element, text);
      }
    },
    submit: () => page.fire(sheet().querySelector("form") as Element, "submit"),
    close: () => page.fire(sheet().querySelector(".sheet-close") as Element, "click"),
    asked: () => view.container.querySelector("dialog.dialog[open]")?.textContent ?? null,
  };
}

test("a password form asks before closing once something is typed, not while it is empty", async () => {
  const account = await openAccount();
  await account.openSheet();
  await account.close();
  expect(account.asked()).toBeNull();
  expect(account.sheetOpen()).toBe(false);

  await account.openSheet();
  await account.fill(OLD, "");
  await account.close();
  expect(account.asked()).toContain("刚填的密码还没有保存");
  expect(account.sheetOpen()).toBe(true);
});

test("a changed password closes the sheet without a question", async () => {
  const account = await openAccount();
  page.api.answer(CHANGE, { json: { token: null, user: {} } });
  await account.openSheet();
  await account.fill(OLD, NEW);
  await account.submit();
  expect(page.api.calls.map((call) => call.route)).toContain(CHANGE);
  expect(account.asked()).toBeNull();
  expect(account.sheetOpen()).toBe(false);
  expect(page.toasts().join()).toContain("密码已修改");
});

test("a change answered after its sheet was cancelled does not close the one opened since", async () => {
  const account = await openAccount();
  const answer = page.api.hold(CHANGE);
  await account.openSheet();
  await account.fill(OLD, NEW);
  await account.submit();
  // Still on its way: 取消 is there to press, and closes the sheet.
  await account.press("取消");
  expect(account.sheetOpen()).toBe(false);

  await account.openSheet();
  await account.fill("typed-again", "");
  const typed = account.sheet().querySelector('input[type="password"]') as HTMLInputElement;
  await answer({ json: { token: null, user: {} } });
  expect(account.sheetOpen()).toBe(true);
  expect(account.sheet().querySelector('input[type="password"]')).toBe(typed);
  expect(typed.value).toBe("typed-again");
  // The password did change: that is still said.
  expect(page.toasts().join()).toContain("密码已修改");
});
