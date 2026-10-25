import { afterAll, expect, test } from "bun:test";
import { createElement, type FunctionComponent } from "react";
import { openPage, untyped } from "../testing/page";

const page = await openPage();
afterAll(page.close);
const {
  SessionExpiredDialog,
  markSessionExpired,
  clearSessionExpired,
  OfflineBanner,
  markServerDown,
  markServerUp,
} = (await import(untyped("./status.tsx"))) as {
  SessionExpiredDialog: FunctionComponent<{ onSignIn: () => void }>;
  markSessionExpired: () => void;
  clearSessionExpired: () => void;
  OfflineBanner: FunctionComponent;
  markServerDown: (why?: "unreachable" | "restarting") => void;
  markServerUp: () => void;
};
afterAll(clearSessionExpired);
afterAll(markServerUp);
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");

test("the banner says the server is restarting when that is why it cannot be reached", async () => {
  const view = await page.mount(
    createElement(QueryClientProvider, { client: new QueryClient() }, createElement(OfflineBanner)),
  );
  expect(view.container.textContent).toBe("");
  await page.settle(() => markServerDown("restarting"));
  expect(view.container.textContent).toContain("服务器正在重启，5 秒后自动重试");
  expect(view.container.textContent).not.toContain("连不上");
  await page.settle(() => markServerDown("unreachable"));
  expect(view.container.textContent).toContain("连不上服务器，5 秒后自动重试");
  await page.settle(markServerUp);
  expect(view.container.textContent).toBe("");
  await view.unmount();
});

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
