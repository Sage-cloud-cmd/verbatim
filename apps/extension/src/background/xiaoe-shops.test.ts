import { beforeEach, expect, mock, test } from "bun:test";

// The table of 小鹅通 shops on their own domains, in a fake `storage.local`, with the person's
// granted permissions and the registered scripts in fakes too.

const stored = new Map<string, unknown>();
const granted = new Set<string>();
const registered = new Map<string, { matches: string[]; js: string[] }>();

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
    permissions: {
      contains: async ({ origins }: { origins: string[] }) => origins.every((o) => granted.has(o)),
    },
    scripting: {
      getRegisteredContentScripts: async ({ ids }: { ids: string[] }) =>
        ids.filter((id) => registered.has(id)).map((id) => ({ id, ...registered.get(id) })),
      registerContentScripts: async (
        scripts: { id: string; matches: string[]; js: string[] }[],
      ) => {
        for (const s of scripts) {
          if (registered.has(s.id)) throw new Error("Duplicate script ID");
          registered.set(s.id, { matches: s.matches, js: s.js });
        }
      },
      updateContentScripts: async (scripts: { id: string; matches: string[]; js: string[] }[]) => {
        for (const s of scripts) registered.set(s.id, { matches: s.matches, js: s.js });
      },
      unregisterContentScripts: async ({ ids }: { ids: string[] }) => {
        for (const id of ids) registered.delete(id);
      },
    },
  },
}));

const shops = await import("./xiaoe-shops");
const { SHOPS_KEY, SHOPS_SCRIPT_ID } = shops;

/** A fresh worker: the module's cache is refilled from storage on first read. */
async function freshWorker() {
  return import(`./xiaoe-shops?worker=${Math.random()}`) as Promise<typeof shops>;
}

beforeEach(() => {
  stored.clear();
  granted.clear();
  registered.clear();
});

test("only lowercase hosts with a shop id survive a read of the table", () => {
  expect(
    shops.parseShops({
      "study.caomaoweilai.com": "apphxnsyo2v3845",
      "Study.Example.com": "apphxnsyo2v3845",
      "evil.com/*": "apphxnsyo2v3845",
      "learn.example.com": "study",
      "other.example.com": 42,
    }),
  ).toEqual({ "study.caomaoweilai.com": "apphxnsyo2v3845" });
  expect(shops.parseShops(["study.caomaoweilai.com"])).toEqual({});
});

test("a shop turned on is looked up by its host, also by the next worker", async () => {
  const worker = await freshWorker();
  expect(await worker.addShop("study.caomaoweilai.com", "apphxnsyo2v3845")).toBe(true);
  expect(await worker.addShop("learn.example.com", "not-a-shop")).toBe(false);
  expect(stored.get(SHOPS_KEY)).toEqual({ "study.caomaoweilai.com": "apphxnsyo2v3845" });

  const lookup = await (await freshWorker()).shopLookup();
  expect(lookup("study.caomaoweilai.com")).toBe("apphxnsyo2v3845");
  expect(lookup("learn.example.com")).toBeNull();
});

test("the platform script runs on exactly the sites whose permission is still held", async () => {
  stored.set(SHOPS_KEY, {
    "study.caomaoweilai.com": "apphxnsyo2v3845",
    "learn.example.com": "appabc123xyz",
  });
  granted.add("https://study.caomaoweilai.com/*");
  granted.add("https://learn.example.com/*");
  const worker = await freshWorker();
  await worker.syncShopScripts();
  expect(registered.get(SHOPS_SCRIPT_ID)?.matches).toEqual([
    "https://study.caomaoweilai.com/*",
    "https://learn.example.com/*",
  ]);

  // The person took one site's permission back on chrome://extensions.
  granted.delete("https://learn.example.com/*");
  await worker.syncShopScripts();
  expect(registered.get(SHOPS_SCRIPT_ID)?.matches).toEqual(["https://study.caomaoweilai.com/*"]);
  expect(stored.get(SHOPS_KEY)).toEqual({ "study.caomaoweilai.com": "apphxnsyo2v3845" });

  granted.clear();
  await worker.syncShopScripts();
  expect(registered.has(SHOPS_SCRIPT_ID)).toBe(false);
  expect(await worker.shopPatterns()).toEqual([]);
});
