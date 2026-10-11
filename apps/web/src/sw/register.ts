// The page's side of the service worker (./sw.ts): registers it in production builds, hears from
// it when the shell of another build is held, and can ask it to compare with the server now.
// Anywhere else (development, or a build with the switch off) a worker left in the browser from
// before is removed.
import { BUILD_META, CACHE_PREFIX, CHECK, isShellReady } from "./shell";
import { SERVICE_WORKER } from "./switch";

/** A tab looked at again after this long asks whether the server has moved on. */
const ASK_AGAIN_MS = 10 * 60_000;

/** The build this page runs, as index.html says; null in development. */
export function runningBuild(): string | null {
  return document.querySelector(`meta[name="${BUILD_META}"]`)?.getAttribute("content") ?? null;
}

const supported = () => typeof navigator !== "undefined" && "serviceWorker" in navigator;

/**
 * Has the worker compare the shell it holds with the server's, and take the server's in when it
 * is another build. Resolves with the build held afterwards; null without a worker, or when it
 * has not answered within `patienceMs`.
 */
export function askWorker(patienceMs: number): Promise<string | null> {
  const active = supported() ? navigator.serviceWorker.controller : null;
  if (!active) return Promise.resolve(null);
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => resolve(null), patienceMs);
    port1.onmessage = (event: MessageEvent<{ build?: unknown }>) => {
      clearTimeout(timer);
      const build = event.data?.build;
      resolve(typeof build === "string" ? build : null);
    };
    active.postMessage(CHECK, [port2]);
  });
}

async function removeWorker(): Promise<void> {
  try {
    for (const registration of await navigator.serviceWorker.getRegistrations()) {
      await registration.unregister();
    }
    for (const name of await caches.keys()) {
      if (name.startsWith(CACHE_PREFIX)) await caches.delete(name);
    }
  } catch {
    // Storage is closed to this page: there is nothing of ours in it either.
  }
}

/**
 * `onShell(build)`: the worker now holds the shell of `build`, which the next load of any page
 * will open. Called for every build it takes in, also the one this page already runs.
 */
export function installWorker(onShell: (build: string) => void): void {
  if (!supported()) return;
  if (!import.meta.env.PROD || !SERVICE_WORKER) {
    void removeWorker();
    return;
  }
  const { serviceWorker } = navigator;
  serviceWorker.addEventListener("message", (event) => {
    if (isShellReady(event.data)) onShell(event.data.build);
  });
  // After the page's own files: registering must not take the line from them on a first visit.
  const register = () => void serviceWorker.register("/sw.js").catch(() => undefined);
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });

  // A page load has the worker compare with the server. A tab that stays open has no page loads,
  // so it asks when it is looked at again; the browser also checks /sw.js itself then.
  let askedAt = Date.now();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || Date.now() - askedAt < ASK_AGAIN_MS) return;
    askedAt = Date.now();
    void askWorker(60_000).then((build) => build && onShell(build));
    void serviceWorker.ready.then((registration) => registration.update()).catch(() => undefined);
  });
}
