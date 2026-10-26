import { afterAll, afterEach, expect, test } from "bun:test";
import { createElement, type FunctionComponent } from "react";
import { openPage, untyped } from "../../testing/page";

const page = await openPage();
afterAll(page.close);

// What of the tab the page reads: the address, the history it rewrites, the tab's own storage.
const tab = {
  location: { hash: "", pathname: "/u", search: "", origin: "http://verbatim.test" },
  history: {
    state: null,
    replaceState() {
      tab.location.hash = "";
    },
  },
  sessionStorage: {
    kept: new Map<string, string>(),
    getItem: (key: string) => tab.sessionStorage.kept.get(key) ?? null,
    setItem: (key: string, value: string) => void tab.sessionStorage.kept.set(key, value),
    removeItem: (key: string) => void tab.sessionStorage.kept.delete(key),
  },
};
const scope = globalThis as unknown as Record<string, unknown>;
const before = Object.keys(tab).map((name) => [name, scope[name]] as const);
Object.assign(scope, tab);
afterAll(() => {
  for (const [name, value] of before) {
    if (value === undefined) delete scope[name];
    else scope[name] = value;
  }
});

const { UploadLinkPage } = (await import(untyped("./UploadLinkPage.tsx"))) as {
  UploadLinkPage: FunctionComponent;
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The page as a tab shows it when opened at `/u` with `hash` after it; no server is there. */
async function openAt(hash: string) {
  tab.location.hash = hash;
  tab.sessionStorage.kept.clear();
  globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
  const view = await page.mount(createElement(UploadLinkPage));
  await page.settle();
  return (view.container.querySelector("main")?.textContent ?? "").replace(/\s+/g, " ").trim();
}

test("opened without its link, the page says to go back and tap the link again", async () => {
  const shown = await openAt("");
  expect(shown).toContain("请回到 DeepTutor，重新点一次那个链接");
  expect(shown).not.toContain("链接不完整");
});

test("a link copied only in part is still called a link that cannot be opened", async () => {
  const shown = await openAt("#copied-only-half");
  expect(shown).toContain("链接不完整");
  expect(shown).not.toContain("重新点一次");
});
