// The inline script vite.config.ts puts into index.html: it starts the first requests of the page
// being opened while the app's scripts are still on their way, so nothing waits for anything else.
// This is the one place that writes API URLs by hand instead of going through `routeUrl` (the
// script runs before any module, and the build's config cannot load the contract package);
// early.test.ts runs it next to the app's own queries and fails when the two ask for different
// URLs. No imports here: vite.config.ts loads this file as it is.

/** What the script leaves behind: when it ran, and each request by the exact URL asked. */
export type EarlyStore = { at: number; requests: Record<string, Promise<Response>> };

declare global {
  interface Window {
    __verbatimEarly?: EarlyStore | undefined;
  }
}

/**
 * Runs in the page as text: it may use nothing but its arguments and the browser. The library asks
 * for who is signed in, the list in the URL's category and order, the category counts and the
 * limits; a video page for the video, its notes and its whole transcript. `at`: the address of the
 * page about to be opened, when that is not the one the browser shows (the sign-in page, as it
 * lets the person in); the address bar's otherwise.
 */
export function startEarly(pageSize: number, transcriptLimit: number, at?: string): void {
  const urls = ["/api/me"];
  const page = at === undefined ? location : new URL(at, location.origin);
  const path = page.pathname;
  const video = /^\/videos\/([^/]+)\/?$/.exec(path);
  if (path === "/") {
    const search = new URLSearchParams(page.search);
    const query = new URLSearchParams({ limit: String(pageSize) });
    const category = search.get("category") ?? "";
    if (/^(active|failed|untagged|#[^\s#]{1,100})$/.test(category)) query.set("category", category);
    const sort = search.get("sort");
    query.set("sort", sort === "oldest" || sort === "longest" ? sort : "newest");
    urls.push(`/api/library/items?${query.toString()}`, "/api/library/categories", "/api/limits");
  } else if (video) {
    let id = video[1] ?? "";
    try {
      id = encodeURIComponent(decodeURIComponent(id));
    } catch {
      id = "";
    }
    if (id !== "")
      urls.push(
        `/api/videos/${id}`,
        `/api/videos/${id}/notes`,
        `/api/videos/${id}/transcript?limit=${transcriptLimit}`,
        "/api/limits",
      );
  }
  const requests: EarlyStore["requests"] = {};
  for (const url of urls) {
    const request = fetch(url, { credentials: "include", headers: { Accept: "application/json" } });
    // An answer nobody takes must not show up as an unhandled failure.
    request.catch(() => undefined);
    requests[url] = request;
  }
  window.__verbatimEarly = { at: Date.now(), requests };
}

/** `startEarly` with the sizes the app asks in (./sizes.ts), as the text of an inline script. */
export function earlyScript(pageSize: number, transcriptLimit: number): string {
  return `(${startEarly.toString()})(${pageSize},${transcriptLimit});`;
}
