import { expect, test } from "bun:test";
import {
  ASSET_CACHE_PREFIX,
  handlingOf,
  isShellReady,
  keepable,
  readShell,
  refreshOf,
  SHELL_CACHE,
  SHELL_READY,
  staleCaches,
} from "./shell";

const origin = "https://verbatim.test";
const get = (path: string, mode = "navigate") =>
  handlingOf({ method: "GET", url: origin + path, mode }, origin);

test("a page of the app being opened is answered with the held shell", () => {
  for (const path of [
    "/",
    "/?category=%23数学&sort=oldest",
    "/videos/v_01HX",
    "/videos/v_01HX?t=90",
    "/settings",
    "/admin",
    "/connect/extension",
    "/mobile",
    "/share?url=https%3A%2F%2Fexample.com%2Fa.mp4",
    "/login?redirect=%2Fsettings",
    "/u",
  ]) {
    expect([path, get(path)]).toEqual([path, "shell"]);
  }
});

test("the API, /mcp and downloads never pass through the worker, however they are asked for", () => {
  for (const path of [
    "/api/me",
    "/api/videos?limit=24&sort=newest",
    "/api/videos/v_1/media",
    "/api/videos/v_1/export?format=srt",
    "/api",
    "/mcp",
    "/mcp/",
    "/downloads/extension.json",
    "/downloads/verbatim-extension.zip",
    // Even a path that looks like a build file.
    "/api/assets/a.js",
    "/downloads/assets/a.js",
  ]) {
    for (const mode of ["navigate", "cors", "same-origin", "no-cors"]) {
      expect([path, mode, get(path, mode)]).toEqual([path, mode, "network"]);
    }
  }
});

test("nothing but a GET is touched", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    for (const path of ["/", "/videos/v_1", "/assets/index-abc.js", "/api/videos"]) {
      const handling = handlingOf({ method, url: origin + path, mode: "navigate" }, origin);
      expect([method, path, handling]).toEqual([method, path, "network"]);
    }
  }
});

test("build files are answered from the cache; other files of the site are the server's", () => {
  expect(get("/assets/index-vMHoffPD.js", "cors")).toBe("asset");
  expect(get("/assets/index-BvFPZR0M.css", "no-cors")).toBe("asset");
  // Opened in a tab of its own, a build file is still a build file.
  expect(get("/assets/vendor-Bl_f-RBO.js", "navigate")).toBe("asset");
  for (const path of ["/sw.js", "/manifest.webmanifest", "/favicon.svg", "/index.html"]) {
    expect([path, get(path, "navigate")]).toEqual([path, "network"]);
    expect([path, get(path, "no-cors")]).toEqual([path, "network"]);
  }
});

test("a page's own requests for app paths are not navigations, and another site is not ours", () => {
  // The worker fetching the shell, a page prefetching: not a page being opened.
  expect(get("/", "cors")).toBe("network");
  expect(get("/settings", "same-origin")).toBe("network");
  const elsewhere = { method: "GET", url: "https://i0.hdslb.com/assets/a.js", mode: "no-cors" };
  expect(handlingOf(elsewhere, origin)).toBe("network");
  expect(handlingOf({ ...elsewhere, url: "https://other.test/", mode: "navigate" }, origin)).toBe(
    "network",
  );
  expect(handlingOf({ method: "GET", url: "not a url", mode: "navigate" }, origin)).toBe("network");
});

const ok = { status: 200, type: "basic", redirected: false };

test("only a whole, direct answer from this site is kept", () => {
  const script = { ...ok, contentType: "application/javascript" };
  expect(keepable(script, "asset")).toBe(true);
  expect(keepable({ ...ok, contentType: "text/css" }, "asset")).toBe(true);
  expect(keepable({ ...ok, contentType: null }, "asset")).toBe(true);
  for (const status of [0, 204, 206, 301, 304, 404, 500, 502]) {
    expect([status, keepable({ ...script, status }, "asset")]).toEqual([status, false]);
  }
  for (const type of ["opaque", "cors", "error", "opaqueredirect"]) {
    expect([type, keepable({ ...script, type }, "asset")]).toEqual([type, false]);
  }
  expect(keepable({ ...script, redirected: true }, "asset")).toBe(false);
});

test("a page standing in for a missing build file is not kept as that file, and the shell must be a page", () => {
  const page = { ...ok, contentType: "text/html; charset=utf-8" };
  expect(keepable(page, "asset")).toBe(false);
  expect(keepable({ ...ok, contentType: "TEXT/HTML" }, "asset")).toBe(false);
  expect(keepable(page, "shell")).toBe(true);
  expect(keepable({ ...ok, contentType: "application/json" }, "shell")).toBe(false);
  expect(keepable({ ...ok, contentType: null }, "shell")).toBe(false);
  expect(keepable({ ...page, status: 503 }, "shell")).toBe(false);
  expect(keepable({ ...page, redirected: true }, "shell")).toBe(false);
});

// As the build writes it (order of attributes and all).
const built = (build: string, entry = "index-vMHoffPD") => `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta name="verbatim-build" content="${build}">
    <meta charset="UTF-8" />
    <title>Verbatim</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <script type="module" crossorigin src="/assets/${entry}.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-Bl_f-RBO.js">
    <link rel="modulepreload" crossorigin href="/assets/vendor-Bl_f-RBO.js">
    <link rel="stylesheet" crossorigin href="/assets/index-BvFPZR0M.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;

const development = `<!doctype html><html><head><title>Verbatim</title>
<script type="module" src="/@vite/client"></script></head>
<body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`;

test("a built index.html says which build it is and which files it starts with", () => {
  expect(readShell(built("4ed55c5033da46d1"))).toEqual({
    kind: "shell",
    build: "4ed55c5033da46d1",
    // Once each, and only build files: not the icon or the manifest.
    files: [
      "/assets/index-vMHoffPD.js",
      "/assets/vendor-Bl_f-RBO.js",
      "/assets/index-BvFPZR0M.css",
    ],
  });
  // The attributes in another order are the same tag.
  const swapped = built("abc").replace(
    '<meta name="verbatim-build" content="abc">',
    '<meta content="abc" name="verbatim-build" />',
  );
  expect(readShell(swapped)).toMatchObject({ kind: "shell", build: "abc" });
});

test("the app's page without a build id, and a page that is not the app's, are told apart", () => {
  expect(readShell(development)).toEqual({ kind: "unmarked" });
  // An id but no build files to start with is not something to open either.
  expect(readShell(built("abc").replace(/\/assets\//g, "/src/"))).toEqual({ kind: "unmarked" });
  expect(readShell("<html><body><h1>502 Bad Gateway</h1></body></html>")).toEqual({
    kind: "foreign",
  });
  expect(readShell("")).toEqual({ kind: "foreign" });
  // A release from before the worker: build files, but no id. Another meta's content is not one.
  const older = built("abc").replace(
    '<meta name="verbatim-build" content="abc">',
    '<meta name="theme-color" content="abc">',
  );
  expect(readShell(older)).toEqual({ kind: "unmarked" });
});

test("another build on the server is taken in; the same build, or not the app answering, changes nothing", () => {
  const fresh = readShell(built("new", "index-NEW"));
  expect(refreshOf("old", fresh)).toEqual({
    do: "take",
    build: "new",
    files: ["/assets/index-NEW.js", "/assets/vendor-Bl_f-RBO.js", "/assets/index-BvFPZR0M.css"],
  });
  // Nothing held yet (a first install): the server's build is taken in.
  expect(refreshOf(null, fresh)).toMatchObject({ do: "take", build: "new" });
  expect(refreshOf("new", fresh)).toEqual({ do: "keep" });
  expect(refreshOf("old", { kind: "foreign" })).toEqual({ do: "keep" });
  expect(refreshOf(null, { kind: "foreign" })).toEqual({ do: "keep" });
});

test("when the server no longer gives out builds for a worker, the worker removes itself", () => {
  // A release from before the worker (after rolling back), or the development server on the
  // same address: holding on to the last shell would keep people on it for good.
  expect(refreshOf("old", readShell(development))).toEqual({ do: "retire" });
  expect(refreshOf(null, readShell(development))).toEqual({ do: "retire" });
});

test("the files of the build held and of the one before stay; older ones and other layouts go", () => {
  const names = [
    SHELL_CACHE,
    `${ASSET_CACHE_PREFIX}a`,
    `${ASSET_CACHE_PREFIX}b`,
    `${ASSET_CACHE_PREFIX}c`,
    "verbatim-shell-v0",
    "verbatim-assets-v0-b",
    "someone-elses-cache",
  ];
  expect(staleCaches(names, ["c", "b"])).toEqual([
    `${ASSET_CACHE_PREFIX}a`,
    "verbatim-shell-v0",
    "verbatim-assets-v0-b",
  ]);
  // A first install has no build before it.
  expect(staleCaches(names, ["c", null])).toEqual([
    `${ASSET_CACHE_PREFIX}a`,
    `${ASSET_CACHE_PREFIX}b`,
    "verbatim-shell-v0",
    "verbatim-assets-v0-b",
  ]);
});

test("only the worker's own announcement counts as one", () => {
  expect(isShellReady({ type: SHELL_READY, build: "abc" })).toBe(true);
  expect(isShellReady({ type: SHELL_READY })).toBe(false);
  expect(isShellReady({ type: "other", build: "abc" })).toBe(false);
  expect(isShellReady(null)).toBe(false);
  expect(isShellReady("verbatim:shell-ready")).toBe(false);
});
