// Answers the page asked for before the app's scripts had arrived. An inline script in index.html
// (./earlyScript.ts) starts the first requests of the page being opened the moment the HTML is
// read; the API client takes each one here instead of asking again.

import type { EarlyStore } from "./earlyScript";

/** Past this the answers are too old to stand in for a request made now. */
const MAX_AGE_MS = 10_000;

const store = (): EarlyStore | undefined =>
  typeof window === "undefined" ? undefined : window.__verbatimEarly;

/** Forget what is left: after signing in or out the answers belong to someone else. */
export function discardEarly(): void {
  if (typeof window !== "undefined") window.__verbatimEarly = undefined;
}

/** The early requests still young enough to stand in for one made now. */
function fresh(now: number): EarlyStore["requests"] | undefined {
  const early = store();
  if (!early) return undefined;
  if (now - early.at > MAX_AGE_MS) {
    discardEarly();
    return undefined;
  }
  return early.requests;
}

/** Whether an answer for exactly `url` is on its way and not yet taken. */
export function hasEarly(url: string, now = Date.now()): boolean {
  return fresh(now)?.[url] !== undefined;
}

/**
 * The answer already on its way for exactly `url`, handed out once. An answer of "not signed in"
 * takes the rest with it: they were refused too, and must not greet the person who then signs in.
 */
export function takeEarly(url: string, now = Date.now()): Promise<Response> | undefined {
  const requests = fresh(now);
  const request = requests?.[url];
  if (!requests || !request) return undefined;
  delete requests[url];
  return request.then((response) => {
    if (response.status === 401) discardEarly();
    return response;
  });
}
