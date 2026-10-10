import { afterAll, expect, test } from "bun:test";
import { createElement, Fragment, type FunctionComponent, type ReactNode } from "react";
import { openPage, untyped } from "../testing/page";

const page = await openPage();
afterAll(page.close);
const { Sheet, useSheetGuard } = (await import(untyped("./Sheet.tsx"))) as {
  Sheet: FunctionComponent<{
    open: boolean;
    title: string;
    onClose: () => void;
    children?: ReactNode;
  }>;
  useSheetGuard: (reason: string | null) => void;
};

const SECRET = "令牌只显示这一次，关闭后就看不到了。";

/**
 * A form as the settings pages put in a sheet, with a dialog of its own; `guard` is what it says
 * closing would lose.
 */
function Form({ guard }: { guard: string | null }) {
  useSheetGuard(guard);
  return createElement(
    Fragment,
    null,
    createElement("input", { defaultValue: "sk-typed-by-hand" }),
    createElement("dialog", { className: "inner" }),
  );
}

async function openSheet(guard: string | null = null) {
  let closes = 0;
  const sheet = (open: boolean, reason: string | null) =>
    createElement(
      Sheet,
      { open, title: "语音识别", onClose: () => closes++ },
      createElement(Form, { guard: reason }),
    );
  const view = await page.mount(sheet(true, guard));
  const find = (selector: string) => {
    const found = view.container.querySelector(selector);
    if (!found) throw new Error(`nothing matches ${selector}`);
    return found as HTMLElement;
  };
  const dialog = find("dialog.sheet") as HTMLDialogElement;
  const question = find("dialog.dialog") as HTMLDialogElement;
  const field = find("input");
  return {
    dialog,
    closes: () => closes,
    /** What the confirmation says while it is up; null while nobody is being asked. */
    asked: () => (question.open ? question.textContent : null),
    answer: (label: string) => {
      const button = [...question.querySelectorAll("button")].find((b) => b.textContent === label);
      if (!button) throw new Error(`the question has no 「${label}」`);
      return page.fire(button, "click");
    },
    /** Whether the field the person typed into is still the one on the page. */
    kept: () => view.container.querySelector("input") === field,
    pressEsc: () => page.fire(dialog, "cancel"),
    pressClose: () => page.fire(find(".sheet-close"), "click"),
    /** The page around the sheet shows it, or not, with another guard. */
    show: (open: boolean, reason: string | null = guard) => view.render(sheet(open, reason)),
  };
}

test("a press outside the content never closes the sheet", async () => {
  const sheet = await openSheet();
  // The backdrop and the panel's own padding both report the <dialog> itself as the target.
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    await page.fire(sheet.dialog, type, { clientX: 4, clientY: 4 });
  }
  expect(sheet.closes()).toBe(0);
});

test("Esc and the close button close a sheet that guards nothing", async () => {
  const sheet = await openSheet();
  const esc = await sheet.pressEsc();
  // The page closes it through `open`, so the browser must not close it on its own first.
  expect(esc.defaultPrevented).toBe(true);
  expect(sheet.closes()).toBe(1);
  await sheet.pressClose();
  expect(sheet.closes()).toBe(2);
  expect(sheet.asked()).toBeNull();
});

test("a guarded sheet asks before Esc or the close button closes it", async () => {
  const sheet = await openSheet(SECRET);
  await sheet.pressEsc();
  expect(sheet.asked()).toContain(SECRET);
  expect(sheet.closes()).toBe(0);

  await sheet.answer("取消");
  expect(sheet.asked()).toBeNull();
  expect(sheet.closes()).toBe(0);
  expect(sheet.dialog.open).toBe(true);
  expect(sheet.kept()).toBe(true);

  await sheet.pressClose();
  expect(sheet.asked()).toContain(SECRET);
  expect(sheet.closes()).toBe(0);
  await sheet.answer("关闭");
  expect(sheet.closes()).toBe(1);
  expect(sheet.asked()).toBeNull();
});

test("a guard that was taken away no longer asks", async () => {
  const sheet = await openSheet(SECRET);
  await sheet.show(true, null);
  await sheet.pressEsc();
  expect(sheet.asked()).toBeNull();
  expect(sheet.closes()).toBe(1);
});

test("the page closing a guarded sheet itself is not questioned", async () => {
  const sheet = await openSheet(SECRET);
  // The content's own 完成 / 保存 end up here: the page stops showing the sheet.
  await sheet.show(false);
  expect(sheet.dialog.open).toBe(false);
  expect(sheet.asked()).toBeNull();
});

test("a question still up goes when the page closes the sheet", async () => {
  const sheet = await openSheet(SECRET);
  await sheet.pressEsc();
  expect(sheet.asked()).toContain(SECRET);
  await sheet.show(false);
  expect(sheet.asked()).toBeNull();
});

test("a dialog inside the content closing does not close the sheet", async () => {
  const sheet = await openSheet();
  const inner = sheet.dialog.querySelector("dialog.inner") as HTMLDialogElement;
  inner.showModal();
  await page.settle(() => inner.close());
  expect(sheet.closes()).toBe(0);
});

test("a guarded sheet the browser closed over its head comes back and asks", async () => {
  const sheet = await openSheet(SECRET);
  // Chrome closes a dialog without `cancel` when Esc follows a refused Esc with no click between.
  await page.settle(() => sheet.dialog.close());
  expect(sheet.dialog.open).toBe(true);
  expect(sheet.asked()).toContain(SECRET);
  expect(sheet.closes()).toBe(0);
  expect(sheet.kept()).toBe(true);
});

test("an unguarded sheet the browser closed tells the page", async () => {
  const sheet = await openSheet();
  await page.settle(() => sheet.dialog.close());
  expect(sheet.closes()).toBe(1);
});
