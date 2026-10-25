import { afterAll, expect, test } from "bun:test";
import { createElement } from "react";
import { openPage } from "../testing/page";
import { pageTitle, useTitle } from "./useTitle";

const page = await openPage();
afterAll(page.close);

const Named = ({ name }: { name: string | null }) => {
  useTitle(name);
  return null;
};

test("a tab is named after the page shown in it, and the name goes with the page", async () => {
  const view = await page.mount(createElement(Named, { name: "设置" }));
  expect(page.document.title).toBe("设置 · Verbatim");
  // The same page showing something else: a video once its title is known, a search term.
  await view.render(createElement(Named, { name: "  特征值与特征向量  " }));
  expect(page.document.title).toBe("特征值与特征向量 · Verbatim");
  await view.render(createElement(Named, { name: null }));
  expect(page.document.title).toBe("Verbatim");
  await view.render(createElement(Named, { name: "视频库" }));
  // Left for a page that has no name of its own: not still called after the one before it.
  await view.unmount();
  expect(page.document.title).toBe("Verbatim");
});

test("a page without words of its own is the site alone", () => {
  expect(pageTitle("")).toBe("Verbatim");
  expect(pageTitle(undefined)).toBe("Verbatim");
});
