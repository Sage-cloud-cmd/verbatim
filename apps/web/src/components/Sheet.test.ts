import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createElement, Fragment, type FunctionComponent, type ReactNode } from "react";
import { openFormPage } from "../testing/formPage";
import { untyped } from "../testing/page";

const page = await openFormPage((ms) => jest.advanceTimersByTime(ms));
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(async () => {
  await page.finish();
  jest.useRealTimers();
});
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

/** `inApp`: on a page of the app, which can be left for another; otherwise the sheet alone. */
async function openSheet(guard: string | null = null, inApp = false) {
  let closes = 0;
  const sheet = (open: boolean, reason: string | null) =>
    createElement(
      Sheet,
      { open, title: "语音识别", onClose: () => closes++ },
      createElement(Form, { guard: reason }),
    );
  const app = inApp ? await page.show(sheet(true, guard)) : null;
  const view = app ?? (await page.mount(sheet(true, guard)));
  const find = (selector: string) => {
    const found = view.container.querySelector(selector);
    if (!found) throw new Error(`nothing matches ${selector}`);
    return found as HTMLElement;
  };
  const dialog = find("dialog.sheet") as HTMLDialogElement;
  const field = find("input");
  // About closing the sheet or about leaving the page: whichever is up.
  const question = () => view.container.querySelector<HTMLDialogElement>("dialog.dialog[open]");
  return {
    dialog,
    closes: () => closes,
    /** What the confirmation says while it is up; null while nobody is being asked. */
    asked: () => question()?.textContent ?? null,
    answer: (label: string) => {
      const button = [...(question()?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent === label,
      );
      if (!button) throw new Error(`the question has no 「${label}」`);
      return page.fire(button, "click");
    },
    /** Where the app is, and going to its other page: back, forward or a link. */
    path: () => app?.path() ?? null,
    leave: async () => {
      if (!app) throw new Error("this sheet is not on a page of the app");
      await app.leave();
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

test("leaving the page asks first while a sheet holds a guard", async () => {
  const sheet = await openSheet(SECRET, true);
  await sheet.leave();
  expect(sheet.path()).toBe("/");
  expect(sheet.asked()).toContain(SECRET);
  expect(sheet.closes()).toBe(0);

  await sheet.answer("取消");
  expect(sheet.path()).toBe("/");
  expect(sheet.asked()).toBeNull();
  expect(sheet.dialog.open).toBe(true);
  expect(sheet.kept()).toBe(true);

  await sheet.leave();
  expect(sheet.asked()).toContain(SECRET);
  await sheet.answer("离开");
  expect(sheet.path()).toBe("/away");
  // What the sheet held is given up with the page.
  expect(sheet.closes()).toBe(1);
});

test("a sheet that guards nothing lets the page be left", async () => {
  const sheet = await openSheet(null, true);
  await sheet.leave();
  expect(sheet.path()).toBe("/away");
  expect(sheet.closes()).toBe(0);
});

test("once the guard is taken away, leaving no longer asks", async () => {
  const sheet = await openSheet(SECRET, true);
  await sheet.show(true, null);
  await sheet.leave();
  expect(sheet.path()).toBe("/away");
});

test("a guarded sheet the page has closed no longer holds anyone on the page", async () => {
  const sheet = await openSheet(SECRET, true);
  await sheet.show(false);
  await sheet.leave();
  expect(sheet.path()).toBe("/away");
});

/** A sheet around `fields`, closed at first; `open()` is the press that brings it up. */
async function sheetWith(...fields: ReactNode[]) {
  const sheet = (open: boolean) =>
    createElement(Sheet, { open, title: "修改密码", onClose: () => {} }, ...fields);
  const view = await page.mount(sheet(false));
  return { open: () => view.render(sheet(true)) };
}
/** The username a password form keeps, unseen, for the password manager. */
const username = createElement("input", { key: "u", id: "username", hidden: true, readOnly: true });
const field = (id: string, props: Record<string, unknown> = {}) =>
  createElement("input", { key: id, id, ...props });

test("an opening sheet puts the focus in its first field, for someone at a keyboard", async () => {
  const sheet = await sheetWith(username, field("current"), field("next"));
  expect(page.focused()).toBeNull();
  await sheet.open();
  // Not the close button, and not the field nobody can see.
  expect(page.focused()?.id).toBe("current");
});

test("a field the content marks takes the focus instead of the first one", async () => {
  const sheet = await sheetWith(field("vendor"), field("key", { "data-autofocus": true }));
  await sheet.open();
  expect(page.focused()?.id).toBe("key");
});

test("on a phone an opening sheet leaves the focus alone, so no keyboard comes up", async () => {
  page.setFinePointer(false);
  const sheet = await sheetWith(field("current"));
  await sheet.open();
  expect(page.focused()).toBeNull();
});
