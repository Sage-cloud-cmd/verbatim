import { beforeEach, expect, mock, test } from "bun:test";

// Turning Verbatim on for a 小鹅通 shop on its own domain, with the browser faked: the tab, the
// person's granted permissions, what the page says about itself, and the registered scripts.

const SITE = "study.caomaoweilai.com";
const COURSE = `https://${SITE}/p/t_pc/course_pc_detail/column/p_6602765ae4b0694cfcd84192`;

const stored = new Map<string, unknown>();
const granted = new Set<string>();
const registered = new Map<string, string[]>();
let tabUrl = COURSE;
let pageSays: { xiaoe: boolean; appId: string | null } = { xiaoe: true, appId: "apphxnsyo2v3845" };
let probes = 0;
const sentToTab: unknown[] = [];

mock.module("wxt/browser", () => ({
  browser: {
    storage: {
      local: {
        get: async (keys: string | string[]) =>
          Object.fromEntries(
            [keys].flat().flatMap((key) => (stored.has(key) ? [[key, stored.get(key)]] : [])),
          ),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) stored.set(key, value);
        },
      },
    },
    tabs: {
      get: async (id: number) => ({ id, url: tabUrl, index: 0, windowId: 1 }),
      sendMessage: async (_id: number, message: unknown) => {
        sentToTab.push(message);
        return { ok: true, value: null };
      },
    },
    action: { setPopup: async () => undefined },
    permissions: {
      contains: async ({ origins }: { origins: string[] }) => origins.every((o) => granted.has(o)),
    },
    scripting: {
      executeScript: async () => {
        probes += 1;
        return [{ result: pageSays }];
      },
      getRegisteredContentScripts: async ({ ids }: { ids: string[] }) =>
        ids.filter((id) => registered.has(id)).map((id) => ({ id, matches: registered.get(id) })),
      registerContentScripts: async (scripts: { id: string; matches: string[] }[]) => {
        for (const s of scripts) registered.set(s.id, s.matches);
      },
      updateContentScripts: async (scripts: { id: string; matches: string[] }[]) => {
        for (const s of scripts) registered.set(s.id, s.matches);
      },
      unregisterContentScripts: async ({ ids }: { ids: string[] }) => {
        for (const id of ids) registered.delete(id);
      },
    },
  },
}));

/** A fresh worker each time: the shop table's cache starts empty. */
const worker = () =>
  import(`./xiaoe-enable?w=${Math.random()}`) as Promise<typeof import("./xiaoe-enable")>;

beforeEach(() => {
  stored.clear();
  granted.clear();
  registered.clear();
  sentToTab.length = 0;
  tabUrl = COURSE;
  pageSays = { xiaoe: true, appId: "apphxnsyo2v3845" };
  probes = 0;
});

test("the popup is told about a shop's own domain, and only that", async () => {
  const { xiaoeSiteOf } = await worker();
  expect(await xiaoeSiteOf({ id: 7, url: COURSE } as never)).toBe(SITE);

  // Not 小鹅通 after all, an official domain (the manifest covers it), or not a `/p/` page.
  pageSays = { xiaoe: false, appId: null };
  expect(await xiaoeSiteOf({ id: 7, url: COURSE } as never)).toBeNull();
  pageSays = { xiaoe: true, appId: "appezrn4igg1968" };
  probes = 0;
  expect(
    await xiaoeSiteOf({
      id: 7,
      url: "https://appezrn4igg1968.pc.xiaoe-tech.com/p/t_pc/course_pc_detail/camp_pro/course_1",
    } as never),
  ).toBeNull();
  expect(await xiaoeSiteOf({ id: 7, url: `https://${SITE}/account/login` } as never)).toBeNull();
  expect(probes).toBe(0);
});

test("without the site's permission nothing is turned on", async () => {
  const { enableXiaoeSite } = await worker();
  const result = await enableXiaoeSite(7);
  expect(result.ok).toBe(false);
  expect(stored.get("xiaoeShops")).toBeUndefined();
  expect(registered.size).toBe(0);
});

test("with it, the tab's own site is remembered as the shop its page names and the panel opens", async () => {
  granted.add(`https://${SITE}/*`);
  const { enableXiaoeSite } = await worker();
  expect(await enableXiaoeSite(7)).toEqual({ ok: true, value: { panel: true } });
  expect(stored.get("xiaoeShops")).toEqual({ [SITE]: "apphxnsyo2v3845" });
  expect(registered.get("xiaoe-shops")).toEqual([`https://${SITE}/*`]);
  expect(sentToTab).toContainEqual({ type: "open_panel" });
});

test("a page that names no single shop, or is no 小鹅通 page, is not turned on", async () => {
  granted.add(`https://${SITE}/*`);
  pageSays = { xiaoe: true, appId: null };
  const { enableXiaoeSite } = await worker();
  expect((await enableXiaoeSite(7)).ok).toBe(false);
  expect(stored.get("xiaoeShops")).toBeUndefined();
  // Nor one that names a shop but is no 小鹅通 page.
  pageSays = { xiaoe: false, appId: "apphxnsyo2v3845" };
  expect((await enableXiaoeSite(7)).ok).toBe(false);
  expect(stored.get("xiaoeShops")).toBeUndefined();
});
