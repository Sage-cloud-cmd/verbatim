import { afterAll, expect, test } from "bun:test";
import { createElement, type FunctionComponent } from "react";
import { openPage, untyped } from "../testing/page";

const page = await openPage();
afterAll(page.close);
const { SessionExpiredDialog, markSessionExpired, clearSessionExpired } = (await import(
  untyped("./status.tsx")
)) as {
  SessionExpiredDialog: FunctionComponent<{ onSignIn: () => void }>;
  markSessionExpired: () => void;
  clearSessionExpired: () => void;
};
afterAll(clearSessionExpired);

test("the 登录已过期 dialog cannot be dismissed into a dead page", async () => {
  let signIns = 0;
  const view = await page.mount(createElement(SessionExpiredDialog, { onSignIn: () => signIns++ }));
  const dialog = view.container.querySelector("dialog") as HTMLDialogElement;
  expect(dialog.open).toBe(false);

  await page.settle(markSessionExpired);
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain("登录已过期");

  const esc = await page.fire(dialog, "cancel");
  expect(esc.defaultPrevented).toBe(true);
  expect(dialog.open).toBe(true);

  // Chrome closes a modal dialog when Esc follows a refused Esc: it comes back, with its way on.
  await page.settle(() => dialog.close());
  expect(dialog.open).toBe(true);
  const signIn = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "重新登录");
  await page.fire(signIn as Element, "click");
  expect(signIns).toBe(1);

  // Signed in again: now it goes, and stays gone.
  await page.settle(clearSessionExpired);
  expect(dialog.open).toBe(false);
});
