// The service worker: opening the app does not wait for the network. It keeps the shell
// (index.html) and the build's files in the browser, answers a page being opened with the held
// shell at once, and compares it with the server's behind that answer. Another build is taken in
// whole (the files its shell names first, then the shell), so the next load opens it. Everything
// else (the API, /mcp, downloads, anything not a GET) never passes through here.
// The decisions are in ./shell.ts; this file only carries them out. Built to /sw.js by
// vite.config.ts, as one file of its own.
import { type Asking, leave, worker } from "./scope";
import {
  type Answered,
  ASSET_CACHE_PREFIX,
  CHECK,
  handlingOf,
  keepable,
  readShell,
  refreshOf,
  SHELL_CACHE,
  SHELL_READY,
  SHELL_URL,
  type ShellReady,
  staleCaches,
} from "./shell";

const describe = (answer: Response): Answered => ({
  status: answer.status,
  type: answer.type,
  redirected: answer.redirected,
  contentType: answer.headers.get("Content-Type"),
});

const heldShell = async () => (await caches.open(SHELL_CACHE)).match(SHELL_URL);

/** The build of the shell held, or null when none is. */
async function heldBuild(): Promise<string | null> {
  const held = await heldShell();
  const shell = held ? readShell(await held.text()) : null;
  return shell?.kind === "shell" ? shell.build : null;
}

/** One build file into `cache`: from an older build's cache when one has it, else the server. */
async function take(cache: Cache, file: string): Promise<void> {
  if (await cache.match(file)) return;
  const answer = (await caches.match(file)) ?? (await fetch(file));
  if (!keepable(describe(answer), "asset")) throw new Error(`${file}: ${answer.status}`);
  await cache.put(file, answer);
}

async function announce(build: string): Promise<void> {
  const message: ShellReady = { type: SHELL_READY, build };
  const pages = await worker.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const page of pages) page.postMessage(message);
}

/** Compares the shell held with the server's and acts on it; the build held afterwards. */
async function compare(): Promise<string | null> {
  const held = await heldBuild();
  let answer: Response;
  try {
    answer = await fetch(SHELL_URL, { cache: "no-cache" });
  } catch {
    return held;
  }
  if (!keepable(describe(answer), "shell")) return held;
  const plan = refreshOf(held, readShell(await answer.clone().text()));
  if (plan.do === "keep") return held;
  if (plan.do === "retire") {
    await leave();
    return null;
  }
  const files = await caches.open(ASSET_CACHE_PREFIX + plan.build);
  try {
    await Promise.all(plan.files.map((file) => take(files, file)));
  } catch {
    // Not all of the build arrived: the held one stays whole, and the next comparison tries again.
    return held;
  }
  await (await caches.open(SHELL_CACHE)).put(SHELL_URL, answer);
  for (const name of staleCaches(await caches.keys(), [plan.build, held])) {
    await caches.delete(name);
  }
  await announce(plan.build);
  return plan.build;
}

let comparing: Promise<string | null> | null = null;

/** One comparison at a time: whoever asks while one is under way gets its answer. */
function refresh(): Promise<string | null> {
  comparing ??= compare()
    .catch(() => null)
    .finally(() => {
      comparing = null;
    });
  return comparing;
}

/** The held shell; with none held, the network, as without a worker. */
async function openShell(request: Request): Promise<Response> {
  return (await heldShell()) ?? fetch(request);
}

/** A build file from the cache; one not there yet from the server, and kept from then on. */
async function buildFile(event: Asking): Promise<Response> {
  const held = await caches.match(event.request, { ignoreVary: true });
  if (held) return held;
  const answer = await fetch(event.request);
  if (keepable(describe(answer), "asset")) {
    const copy = answer.clone();
    event.waitUntil(
      heldBuild().then(async (build) => {
        if (build) await (await caches.open(ASSET_CACHE_PREFIX + build)).put(event.request, copy);
      }),
    );
  }
  return answer;
}

worker.addEventListener("install", (event) => {
  // The shell and its files are taken in first. When that fails the worker installs all the
  // same: pages load from the network until a later comparison gets through.
  event.waitUntil(refresh().then(() => worker.skipWaiting()));
});

// Pages already open are answered from here on too: their later files are kept as they load.
worker.addEventListener("activate", (event) => event.waitUntil(worker.clients.claim()));

worker.addEventListener("fetch", (event) => {
  const handling = handlingOf(event.request, worker.location.origin);
  if (handling === "shell") {
    event.respondWith(openShell(event.request));
    event.waitUntil(refresh());
  } else if (handling === "asset") {
    event.respondWith(buildFile(event));
  }
});

worker.addEventListener("message", (event) => {
  if (event.data !== CHECK) return;
  const [port] = event.ports;
  event.waitUntil(refresh().then((build) => port?.postMessage({ build })));
});
