import { ExtensionRelease } from "@verbatim/contract";
import { isNewerVersion } from "@verbatim/core";

// Whether the Verbatim server offers a newer extension than the one installed. People load the
// extension unpacked from the site's zip, so Chrome never updates it: the background reads the
// server's release file now and then, and the popup, options page and panel show what it found.

/** `storage.local` key of the last check. */
export const RELEASE_KEY = "release";

/** The last check, as stored. */
export type ReleaseCheck = {
  /** The server that was asked. A check of another server says nothing about this one. */
  serverOrigin: string;
  /** The version the server last offered; kept when a later check fails. */
  version: string | null;
  checkedAt: string;
  /** Whether the last check read a release at all. */
  ok: boolean;
};

export type UpdateStatus = {
  installed: string;
  latest: string | null;
  /** `latest` is newer than `installed`. */
  available: boolean;
  /** Null before the first check of the configured server. */
  checkedAt: string | null;
  failed: boolean;
};

/**
 * The release in the body of `/downloads/extension.json`. The file is static: when it is missing
 * the server answers with the website's HTML, which is no release.
 */
export function parseRelease(body: string): ExtensionRelease | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = ExtensionRelease.safeParse(json);
  return parsed.success ? parsed.data : null;
}

function storedCheck(value: unknown): ReleaseCheck | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.serverOrigin !== "string" || typeof raw.checkedAt !== "string") return null;
  return {
    serverOrigin: raw.serverOrigin,
    version: typeof raw.version === "string" ? raw.version : null,
    checkedAt: raw.checkedAt,
    ok: raw.ok === true,
  };
}

/** What to store after asking `serverOrigin`: a failed check keeps the version already known. */
export function nextCheck(
  previous: unknown,
  serverOrigin: string,
  release: ExtensionRelease | null,
  now: string,
): ReleaseCheck {
  if (release) return { serverOrigin, version: release.version, checkedAt: now, ok: true };
  const known = storedCheck(previous);
  return {
    serverOrigin,
    version: known?.serverOrigin === serverOrigin ? known.version : null,
    checkedAt: now,
    ok: false,
  };
}

/** Where the installed extension stands against what the configured server last offered. */
export function updateStatus(
  stored: unknown,
  serverOrigin: string,
  installed: string,
): UpdateStatus {
  const check = storedCheck(stored);
  if (!check || check.serverOrigin !== serverOrigin) {
    return { installed, latest: null, available: false, checkedAt: null, failed: false };
  }
  return {
    installed,
    latest: check.version,
    available: check.version !== null && isNewerVersion(check.version, installed),
    checkedAt: check.checkedAt,
    failed: !check.ok,
  };
}
