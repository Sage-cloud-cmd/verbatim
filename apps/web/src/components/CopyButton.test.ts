import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createElement, type FunctionComponent } from "react";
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
const { CopyButton } = (await import(untyped("./CopyButton.tsx"))) as {
  CopyButton: FunctionComponent<{ text: string; toastText?: string; onCopied?: () => void }>;
};

const TOKEN = "vbt_mcp_3f9a7c2e51b84d06a1c9e7f2";

async function showButton() {
  let copied = 0;
  const view = await page.show(
    createElement(CopyButton, {
      text: TOKEN,
      toastText: "已复制，发给对方就行",
      onCopied: () => copied++,
    }),
  );
  const button = view.container.querySelector("button") as HTMLButtonElement;
  return {
    press: () => page.fire(button, "click"),
    says: () => button.textContent,
    /** How often the page was told the text is now on the clipboard. */
    copied: () => copied,
    /** What is left on the page besides the button itself. */
    leftovers: () => view.container.querySelectorAll("textarea").length,
  };
}

test("a press copies the text and the button says so for a moment", async () => {
  const button = await showButton();
  await button.press();
  expect(page.clipboard.texts).toEqual([TOKEN]);
  expect(button.says()).toBe("已复制");
  expect(button.copied()).toBe(1);
  await page.wait(2_000);
  expect(button.says()).toBe("复制");
});

for (const api of ["absent", "refused"] as const) {
  test(`with the Clipboard API ${api}, the text is still copied the older way`, async () => {
    page.clipboard.api = api;
    const button = await showButton();
    await button.press();
    expect(page.clipboard.texts).toEqual([TOKEN]);
    expect(button.says()).toBe("已复制");
    expect(button.copied()).toBe(1);
    // The field the text was selected in for a moment is gone again.
    expect(button.leftovers()).toBe(0);
  });
}

test("when the browser will not copy at all, the button itself says so", async () => {
  page.clipboard.api = "refused";
  page.clipboard.command = false;
  const button = await showButton();
  await button.press();
  expect(page.clipboard.texts).toEqual([]);
  expect(button.says()).toContain("复制失败");
  expect(button.says()).toContain("手动选中");
  // Nobody is told the text is on the clipboard: a guard on a secret shown once stays.
  expect(button.copied()).toBe(0);
  expect(page.toasts()).toEqual([]);
  expect(button.leftovers()).toBe(0);
  // Long enough to be read, then the button is itself again.
  await page.wait(3_000);
  expect(button.says()).toContain("复制失败");
  await page.wait(4_000);
  expect(button.says()).toBe("复制");
});
