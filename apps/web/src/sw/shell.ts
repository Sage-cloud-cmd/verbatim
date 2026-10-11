// What the service worker (./sw.ts) decides, as plain functions: which requests it answers from
// its caches, which answers it may keep, what a page's HTML says about its build, and what to do
// when the server's HTML is not the one held. The page (./register.ts) and vite.config.ts read the
// names here too. No imports: vite.config.ts loads this file as it is.

/** The `<meta name>` under which the build writes its id into index.html. */
export const BUILD_META = "verbatim-build";

/** The shell: the one HTML file every page of the app starts from. */
export const SHELL_URL = "/index.html";

// A change to how the caches are laid out gets a new number; the worker deletes the old ones.
const LAYOUT = "v1";
/** Every cache of this app starts with this, whatever its layout. */
export const CACHE_PREFIX = "verbatim-";
/** Holds the shell alone. */
export const SHELL_CACHE = `${CACHE_PREFIX}shell-${LAYOUT}`;
/** One cache of `/assets/` files for each build, named by the build's id. */
export const ASSET_CACHE_PREFIX = `${CACHE_PREFIX}assets-${LAYOUT}-`;

/** Page to worker: compare the shell held with the server's now; answered on the port sent along. */
export const CHECK = "verbatim:check-shell";
/** Worker to pages: the shell of this build is held now, and the next load opens it. */
export const SHELL_READY = "verbatim:shell-ready";

export type ShellReady = { type: typeof SHELL_READY; build: string };

export function isShellReady(message: unknown): message is ShellReady {
  if (typeof message !== "object" || message === null) return false;
  const { type, build } = message as Record<string, unknown>;
  return type === SHELL_READY && typeof build === "string";
}

/** What the worker needs to know of a request. */
export type Asked = { method: string; url: string; mode: string };

/**
 * `shell`: a page of the app being opened, answered with the held index.html. `asset`: a build
 * file, answered from the cache when it is there. `network`: not the worker's business; the
 * browser handles it as if there were no worker.
 */
export type Handling = "shell" | "asset" | "network";

/** Paths the server answers itself, never the app: the API, the MCP endpoint, the downloads. */
const SERVER_PATHS = /^\/(?:api|mcp|downloads)(?:\/|$)/;

export function handlingOf(asked: Asked, origin: string): Handling {
  if (asked.method !== "GET") return "network";
  let url: URL;
  try {
    url = new URL(asked.url);
  } catch {
    return "network";
  }
  if (url.origin !== origin) return "network";
  const path = url.pathname;
  if (SERVER_PATHS.test(path)) return "network";
  if (path.startsWith("/assets/")) return "asset";
  if (asked.mode !== "navigate") return "network";
  // A file asked for by name (sw.js, the manifest, an icon) is the server's to answer.
  if (path.slice(path.lastIndexOf("/") + 1).includes(".")) return "network";
  return "shell";
}

/** What the worker needs to know of an answer. */
export type Answered = {
  status: number;
  /** `basic`: from this site itself, readable in full. */
  type: string;
  redirected: boolean;
  contentType: string | null;
};

/**
 * Whether an answer may go into a cache: a whole, direct answer from this site. A build file must
 * not be HTML (a server answering a missing file with a page), the shell must be.
 */
export function keepable(answered: Answered, as: "shell" | "asset"): boolean {
  if (answered.status !== 200 || answered.type !== "basic" || answered.redirected) return false;
  const html = /^text\/html\b/i.test(answered.contentType ?? "");
  return as === "shell" ? html : !html;
}

/**
 * What a piece of HTML is. `shell`: this app's index.html from a build that carries its id, with
 * the files it starts with. `unmarked`: this app's index.html without an id (the development
 * server, a release from before the worker existed). `foreign`: something else that answered in
 * the server's place (a proxy's error page, a hotel's sign-in page).
 */
export type Shell =
  | { kind: "shell"; build: string; files: string[] }
  | { kind: "unmarked" }
  | { kind: "foreign" };

export function readShell(html: string): Shell {
  if (!/<div id="root">/.test(html)) return { kind: "foreign" };
  const meta = new RegExp(`<meta\\b[^>]*\\bname="${BUILD_META}"[^>]*>`).exec(html)?.[0];
  const build = meta ? /\bcontent="([\w-]+)"/.exec(meta)?.[1] : undefined;
  const files = new Set<string>();
  for (const [, file] of html.matchAll(/\b(?:src|href)="(\/assets\/[^"?#]+)"/g)) {
    if (file) files.add(file);
  }
  if (!build || files.size === 0) return { kind: "unmarked" };
  return { kind: "shell", build, files: [...files] };
}

/**
 * What the worker does once the server has answered for the shell. `keep`: nothing (the same
 * build, or not the app answering). `take`: another build; its files go into the cache first, and
 * only when all of them are there does its shell replace the held one. `retire`: the server no
 * longer gives out builds for a worker, so the worker removes itself and its caches.
 */
export type Refresh =
  | { do: "keep" }
  | { do: "take"; build: string; files: string[] }
  | { do: "retire" };

export function refreshOf(heldBuild: string | null, fresh: Shell): Refresh {
  if (fresh.kind === "foreign") return { do: "keep" };
  if (fresh.kind === "unmarked") return { do: "retire" };
  if (fresh.build === heldBuild) return { do: "keep" };
  return { do: "take", build: fresh.build, files: fresh.files };
}

/**
 * The caches to delete, given every cache's name and the builds whose files stay: the build now
 * held and the one before it (a tab still on that one can go on loading its pages). Caches in
 * another layout go; caches that are not this app's are left alone.
 */
export function staleCaches(
  names: readonly string[],
  keepBuilds: readonly (string | null)[],
): string[] {
  const kept = new Set<string>([SHELL_CACHE]);
  for (const build of keepBuilds) if (build) kept.add(ASSET_CACHE_PREFIX + build);
  return names.filter((name) => name.startsWith(CACHE_PREFIX) && !kept.has(name));
}
