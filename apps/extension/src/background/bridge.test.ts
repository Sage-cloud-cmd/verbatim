import { afterAll, beforeEach, expect, mock, test } from "bun:test";

// The worker as the website's pairing bridge sees it: settings and the refusal in a fake
// `storage.local`, and the server answering through `fetch`.

const SERVER = "https://verbatim.example.com";
const CONNECT_PAGE = `${SERVER}/connect/extension`;
const PAGE = "https://www.bilibili.com/video/BV1ab411c7de";

const stored = new Map<string, unknown>();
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
        remove: async (key: string) => void stored.delete(key),
      },
    },
  },
}));
const { api } = await import("./api");
const { bridgePair, bridgeStatus } = await import("./bridge");
const { REFUSED_KEY } = await import("./refusals");

let answer = () => new Response(null, { status: 401 });
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => answer()) as unknown as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

/** Lets the worker's fire-and-forget bookkeeping finish. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  stored.clear();
  stored.set("serverOrigin", SERVER);
  stored.set("token", "token-old-aaaaaaaa");
});

test("a token the server refused is reported to the website as not connected, so it pairs again", async () => {
  expect(await bridgeStatus(CONNECT_PAGE)).toEqual({ paired: true });
  answer = () => Response.json({ error: { code: "unauthorized", message: "x" } }, { status: 401 });
  expect((await api.lookup(PAGE)).ok).toBe(false);
  await settled();
  expect(await bridgeStatus(CONNECT_PAGE)).toEqual({ paired: false });
  // The connect page hands over a new token: that one is connected at once.
  expect(await bridgePair(CONNECT_PAGE, "token-new-bbbbbbbb")).toEqual({ ok: true });
  expect(await bridgeStatus(CONNECT_PAGE)).toEqual({ paired: true });
});

test("the same token answered again by the server is connected again", async () => {
  answer = () => new Response(null, { status: 401 });
  await api.lookup(PAGE);
  await settled();
  expect(await bridgeStatus(CONNECT_PAGE)).toEqual({ paired: false });
  // A request that never reached the server says nothing about the token.
  answer = () => new Response(null, { status: 503 });
  await api.lookup(PAGE);
  await settled();
  expect(await bridgeStatus(CONNECT_PAGE)).toEqual({ paired: false });
  answer = () => Response.json({ video: null });
  expect((await api.lookup(PAGE)).ok).toBe(true);
  await settled();
  expect(await bridgeStatus(CONNECT_PAGE)).toEqual({ paired: true });
});

test("what is remembered of a refused token is a fingerprint, not the token", async () => {
  answer = () => new Response(null, { status: 401 });
  await api.lookup(PAGE);
  await settled();
  const remembered = stored.get(REFUSED_KEY);
  expect(remembered).toMatch(/^[0-9a-f]{24}$/);
  // Only the settings themselves hold the token.
  expect([...stored.values()].filter((value) => String(value).includes("aaaa"))).toEqual([
    "token-old-aaaaaaaa",
  ]);
});
