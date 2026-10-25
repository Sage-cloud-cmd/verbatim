import { afterEach, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { defaultParseSearch } from "@tanstack/react-router";
import { parseLibrarySearch } from "../features/library/shelf";
import { createApiClient } from "./client";
import { takeEarly } from "./early";
import { type EarlyStore, earlyScript, startEarly } from "./earlyScript";
import { limitsQuery, loadLibrary, loadVideoPage, meQuery } from "./queries";
import { PAGE_SIZE, TRANSCRIPT_LIMIT } from "./sizes";

const realFetch = globalThis.fetch;
const globals = globalThis as { window?: unknown };
afterEach(() => {
  globalThis.fetch = realFetch;
  delete globals.window;
});

/** Runs the inline script as index.html would, on a page at `pageUrl`; the URLs it asked for. */
function scriptAsks(pageUrl: string): string[] {
  const asked: string[] = [];
  const page = new URL(pageUrl, "https://verbatim.test");
  const fakeFetch = (url: string) => {
    asked.push(url);
    return Promise.resolve(new Response(null, { status: 204 }));
  };
  const fakeWindow: { __verbatimEarly?: EarlyStore } = {};
  const script = earlyScript(PAGE_SIZE, TRANSCRIPT_LIMIT);
  new Function("location", "fetch", "window", script)(page, fakeFetch, fakeWindow);
  expect(Object.keys(fakeWindow.__verbatimEarly?.requests ?? {})).toEqual(asked);
  return asked;
}

/** The URLs the app's own queries ask for when `run` fetches them on an empty cache. */
async function appAsks(run: (client: QueryClient) => Promise<unknown>[]): Promise<string[]> {
  const asked: string[] = [];
  globalThis.fetch = ((input: string) => {
    asked.push(input);
    return Promise.resolve(new Response("{}", { status: 500 }));
  }) as unknown as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await Promise.allSettled(run(client));
  // Requests started without being waited for (the video page's loader) have been made by now.
  await Bun.sleep(0);
  return asked;
}

/** What opening the library at `pageUrl` asks for: the route reads category and order from the URL. */
function libraryAsks(pageUrl: string): Promise<string[]> {
  const { search } = new URL(pageUrl, "https://verbatim.test");
  const { category, sort = "newest" } = parseLibrarySearch(defaultParseSearch(search));
  return appAsks((client) => {
    // The route's loader, with nothing held yet.
    loadLibrary(client, category, sort);
    return [client.fetchQuery(meQuery)];
  });
}

test("the early script asks for exactly what the library asks for, in every category and order", async () => {
  for (const pageUrl of [
    "/",
    "/?category=active",
    "/?sort=oldest",
    `/?category=${encodeURIComponent("#家庭教育")}&sort=longest`,
    "/?category=untagged&sort=newest",
    // Not a category or an order the library knows: it shows everything, newest first.
    "/?category=nonsense&sort=sideways",
  ]) {
    const early = scriptAsks(pageUrl);
    expect({ pageUrl, asked: early.toSorted() }).toEqual({
      pageUrl,
      asked: (await libraryAsks(pageUrl)).toSorted(),
    });
    expect(early.length).toBe(4);
  }
});

test("the early script asks for exactly what a video page opened from its address asks for", async () => {
  for (const id of ["v_3f9a0c1d2e4b5a67", "a b/c"]) {
    const early = scriptAsks(`/videos/${encodeURIComponent(id)}?t=1200`);
    const app = await appAsks((client) => {
      // The route's loader, with nothing known about the video yet.
      loadVideoPage(client, id, true);
      return [client.fetchQuery(meQuery), client.fetchQuery(limitsQuery)];
    });
    expect({ id, asked: early.toSorted() }).toEqual({ id, asked: app.toSorted() });
    expect(early.length).toBe(5);
  }
});

test("on any other page the early script only asks who is signed in", async () => {
  const me = await appAsks((client) => [client.fetchQuery(meQuery)]);
  for (const pageUrl of ["/login?redirect=%2F", "/settings", "/videos", "/u"]) {
    expect({ pageUrl, asked: scriptAsks(pageUrl) }).toEqual({ pageUrl, asked: me });
  }
});

/** What the sign-in page starts for the page it is letting the person into, at `destination`. */
function enteringAsks(destination: string): string[] {
  const asked: string[] = [];
  const fakeWindow: { __verbatimEarly?: EarlyStore } = {};
  globals.window = fakeWindow;
  globalThis.fetch = ((url: string) => {
    asked.push(url);
    return Promise.resolve(new Response(null, { status: 204 }));
  }) as unknown as typeof fetch;
  const scope = globalThis as { location?: unknown };
  const before = scope.location;
  scope.location = new URL("/login?redirect=%2F", "https://verbatim.test");
  try {
    startEarly(PAGE_SIZE, TRANSCRIPT_LIMIT, destination);
  } finally {
    if (before === undefined) delete scope.location;
    else scope.location = before;
    delete globals.window;
  }
  expect(Object.keys(fakeWindow.__verbatimEarly?.requests ?? {})).toEqual(asked);
  return asked;
}

test("signing in asks for the first data of the page being entered, not of the sign-in page", async () => {
  const destination = "/?category=failed&sort=oldest";
  const library = await libraryAsks(destination);
  expect(enteringAsks(destination).toSorted()).toEqual(library.toSorted());
  expect(enteringAsks("/videos/v_3f9a0c1d2e4b5a67")).toHaveLength(5);
  expect(enteringAsks("/settings#providers")).toEqual(["/api/me"]);
});

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const me = { id: "u1", email: "a@verbatim.test", name: "A", role: "member" };

function leaveEarly(requests: Record<string, Response>, at = Date.now()) {
  const store: EarlyStore = {
    at,
    requests: Object.fromEntries(
      Object.entries(requests).map(([url, response]) => [url, Promise.resolve(response)]),
    ),
  };
  globals.window = { __verbatimEarly: store };
  return store;
}

test("an early answer is handed out once, and only for the exact URL", async () => {
  leaveEarly({ "/api/videos?limit=24&sort=newest": ok({}) });
  expect(takeEarly("/api/videos?limit=24&sort=oldest")).toBeUndefined();
  expect(takeEarly("/api/videos")).toBeUndefined();
  expect((await takeEarly("/api/videos?limit=24&sort=newest"))?.status).toBe(200);
  expect(takeEarly("/api/videos?limit=24&sort=newest")).toBeUndefined();
});

test("an early answer that has grown old is not used", () => {
  const now = Date.now();
  leaveEarly({ "/api/me": ok(me) }, now - 9_000);
  expect(takeEarly("/api/me", now)).toBeDefined();
  leaveEarly({ "/api/me": ok(me) }, now - 11_000);
  expect(takeEarly("/api/me", now)).toBeUndefined();
});

test("being told nobody is signed in drops the other early answers", async () => {
  leaveEarly({
    "/api/me": new Response("{}", { status: 401 }),
    "/api/limits": new Response("{}", { status: 401 }),
  });
  expect((await takeEarly("/api/me"))?.status).toBe(401);
  expect(takeEarly("/api/limits")).toBeUndefined();
});

test("the client takes the early answer instead of asking, then asks as usual", async () => {
  leaveEarly({ "/api/me": ok(me) });
  let asked = 0;
  const call = createApiClient({
    early: takeEarly,
    fetch: async () => {
      asked += 1;
      return ok({ ...me, name: "B" });
    },
  });
  expect((await call("me")).name).toBe("A");
  expect(asked).toBe(0);
  expect((await call("me")).name).toBe("B");
  expect(asked).toBe(1);
});
