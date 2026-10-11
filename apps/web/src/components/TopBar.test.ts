import { afterAll, expect, test } from "bun:test";
import type { Me } from "@verbatim/contract";
import { createElement, type FunctionComponent, type ReactNode } from "react";
import { openPage, untyped } from "../testing/page";

const page = await openPage();
afterAll(page.close);
const { TopBar } = (await import(untyped("./TopBar.tsx"))) as {
  TopBar: FunctionComponent<{ me: Me | undefined; onSignOut: () => void; children?: ReactNode }>;
};
const { noteLocation } = (await import(untyped("../features/library/returnTo.ts"))) as {
  noteLocation: (index: number, pathname: string, search: Record<string, unknown>) => void;
};
const { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } =
  await import("@tanstack/react-router");

const me: Me = {
  id: "u1",
  name: "小明",
  email: "ming@example.test",
  role: "member",
} as Me;

/** The app's top bar over a library page and a settings page, starting at `at`. */
async function openApp(at: string) {
  const root = createRootRoute({
    component: () => createElement(TopBar, { me, onSignOut: () => {} }, createElement(Outlet)),
  });
  const routeTree = root.addChildren([
    createRoute({ getParentRoute: () => root, path: "/", component: () => "视频库页" }),
    createRoute({ getParentRoute: () => root, path: "/settings", component: () => "设置页" }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const view = await page.mount(createElement(RouterProvider, { router }));
  await page.settle();
  const tab = () => {
    const found = [...view.container.querySelectorAll(".tb-tab")].find(
      (el) => el.textContent === "视频库",
    );
    if (!found) throw new Error("no 视频库 tab");
    const url = new URL(found.getAttribute("href") ?? "", "http://localhost");
    return {
      path: url.pathname,
      category: url.searchParams.get("category"),
      sort: url.searchParams.get("sort"),
    };
  };
  return { tab, go: (to: string) => page.settle(() => void router.navigate({ to })) };
}

test("the 视频库 tab from another page returns to the category and order last used", async () => {
  noteLocation(0, "/", { category: "failed", sort: "oldest", q: "特征" });
  const app = await openApp("/settings");
  // Back from 去设置: the failed ones, oldest first, as they were left.
  expect(app.tab()).toEqual({ path: "/", category: "failed", sort: "oldest" });
});

test("on the library itself the same tab starts over with all of it", async () => {
  noteLocation(0, "/", { category: "failed", sort: "oldest" });
  const app = await openApp("/");
  expect(app.tab()).toEqual({ path: "/", category: null, sort: null });
  // The tab follows the page: leaving for settings makes it a way back.
  await app.go("/settings");
  expect(app.tab()).toEqual({ path: "/", category: "failed", sort: "oldest" });
});
