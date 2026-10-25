// What the pages know about the browser extension: the release the site serves, and whether this
// browser has the extension (installed, paired, which version).
import { queryOptions, useQuery } from "@tanstack/react-query";
import { EXTENSION_RELEASE_PATH, ExtensionRelease } from "@verbatim/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { type ExtensionPresence, pingExtension } from "./extension";
import { formatBytes } from "./format";

export const extensionReleaseQuery = queryOptions({
  queryKey: ["extension-release"] as const,
  queryFn: async ({ signal }): Promise<ExtensionRelease | null> => {
    // A static file next to the web build, not an API route, so not the typed client. no-store:
    // a release made while the page is open shows up on the next look.
    let response: Response;
    try {
      response = await fetch(EXTENSION_RELEASE_PATH, { cache: "no-store", signal });
    } catch {
      // No answer at all: the same signal as an unreachable API (banner, retries).
      throw new ApiError("network", "网络连接失败", null);
    }
    // Without a release the file is missing, and the server answers with the page's own HTML.
    if (!response.ok) return null;
    const parsed = ExtensionRelease.safeParse(await response.json().catch(() => null));
    return parsed.success ? parsed.data : null;
  },
  staleTime: 60_000,
});

/** The release the site offers; undefined while loading, null when there is none to offer. */
export function useExtensionRelease(): ExtensionRelease | null | undefined {
  const query = useQuery(extensionReleaseQuery);
  return query.isError ? null : query.data;
}

/** 「0.2.2 · 167 KB」 */
export const releaseLabel = (release: ExtensionRelease) =>
  `${release.version} · ${formatBytes(release.size)}`;

/** The folder unzipping makes: the zip's name without `.zip` (verbatim-extension-0.2.2). */
export const releaseFolder = (release: ExtensionRelease) =>
  release.file.slice(release.file.lastIndexOf("/") + 1).replace(/\.zip$/, "");

const samePresence = (a: ExtensionPresence | null | undefined, b: ExtensionPresence | null) =>
  a === b || (a != null && b != null && a.paired === b.paired && a.version === b.version);

/** Each ping waits this long for an answer before calling the extension absent. */
const PING_TIMEOUT_MS = 1_500;
/** How often the install page asks while it waits for the extension to appear or update. */
const POLL_MS = 2_000;

/** Where this browser keeps what the extension last answered here: a page opens on it. */
const LAST_KEY = "verbatim:extension";

/**
 * What the extension last answered in this browser: null when nothing did (not installed);
 * undefined when it has never been asked here, or this browser keeps nothing (private browsing).
 */
export function lastPresence(): ExtensionPresence | null | undefined {
  try {
    const kept = localStorage.getItem(LAST_KEY);
    if (kept === "absent") return null;
    const { paired, version } = JSON.parse(kept ?? "null") as Record<string, unknown>;
    return typeof paired === "boolean" && typeof version === "string"
      ? { paired, version }
      : undefined;
  } catch {
    return undefined;
  }
}

function rememberPresence(presence: ExtensionPresence | null): void {
  try {
    const { paired, version } = presence ?? {};
    localStorage.setItem(LAST_KEY, presence ? JSON.stringify({ paired, version }) : "absent");
  } catch {
    // Storage is closed: the next page asks again from nothing.
  }
}

/**
 * Whether this browser has the extension: null when nothing answers. A page opens on what it
 * answered last time in this browser (undefined only when it was never asked here), so "not
 * installed" or "connected" shows at once instead of after the second and a half a silent
 * extension takes to time out; `live` says the page has heard from it (or timed out) itself.
 * Asks again whenever the page comes back into view (the person may have installed it in another
 * tab). With `poll`, also asks every `POLL_MS` while the page is visible and `poll` says so for
 * the latest answer: a freshly installed extension reaches open pages on its own, so the install
 * page notices without a reload.
 */
export function useExtensionPresence(poll?: (presence: ExtensionPresence | null) => boolean) {
  const [seen, setSeen] = useState(() => ({ presence: lastPresence(), live: false }));
  const latest = useRef(seen.presence);
  latest.current = seen.presence;
  const shouldPoll = useRef(poll);
  shouldPoll.current = poll;
  const polling = poll !== undefined;
  const alive = useRef(true);
  const inflight = useRef<Promise<ExtensionPresence | null> | null>(null);

  // One ping at a time; a second ask while one runs gets the same answer.
  const check = useCallback((): Promise<ExtensionPresence | null> => {
    if (!inflight.current) {
      inflight.current = pingExtension(PING_TIMEOUT_MS).then((next) => {
        inflight.current = null;
        rememberPresence(next);
        if (alive.current)
          setSeen((prev) =>
            prev.live && samePresence(prev.presence, next) ? prev : { presence: next, live: true },
          );
        return next;
      });
    }
    return inflight.current;
  }, []);

  useEffect(() => {
    alive.current = true;
    void check();
    const visible = () => document.visibilityState === "visible";
    const onShow = () => {
      if (visible()) void check();
    };
    window.addEventListener("focus", onShow);
    document.addEventListener("visibilitychange", onShow);
    const timer = polling
      ? window.setInterval(() => {
          const wants = shouldPoll.current;
          if (wants && visible() && latest.current !== undefined && wants(latest.current)) {
            void check();
          }
        }, POLL_MS)
      : 0;
    return () => {
      alive.current = false;
      window.removeEventListener("focus", onShow);
      document.removeEventListener("visibilitychange", onShow);
      window.clearInterval(timer);
    };
  }, [check, polling]);

  return { presence: seen.presence, live: seen.live, recheck: check };
}
