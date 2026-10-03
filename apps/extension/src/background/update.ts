import { EXTENSION_RELEASE_PATH, type ExtensionRelease } from "@verbatim/contract";
import { browser } from "wxt/browser";
import { readSettings } from "../lib/settings";
import {
  nextCheck,
  parseRelease,
  RELEASE_KEY,
  type UpdateStatus,
  updateStatus,
} from "../lib/update";

/** Checked on install, on browser start and every six hours. */
export const UPDATE_ALARM = "update-check";
const EVERY_MINUTES = 6 * 60;
const TIMEOUT_MS = 8_000;
/** The website's accent (`--accent` in ui/base.css); a badge has no dark variant. */
const BADGE_COLOR = "#0e7c86";

function installedVersion(): string {
  return browser.runtime.getManifest().version;
}

async function fetchRelease(serverOrigin: string): Promise<ExtensionRelease | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${serverOrigin}${EXTENSION_RELEASE_PATH}`, {
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
    });
    return response.ok ? parseRelease(await response.text()) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The last check against the installed version; no network. */
export async function readUpdate(): Promise<UpdateStatus> {
  const [{ serverOrigin }, stored] = await Promise.all([
    readSettings(),
    browser.storage.local.get(RELEASE_KEY),
  ]);
  return updateStatus(stored[RELEASE_KEY], serverOrigin, installedVersion());
}

/** The toolbar button says so while a newer version is out, and goes back to plain otherwise. */
async function showBadge(status: UpdateStatus): Promise<void> {
  const latest = status.available ? status.latest : null;
  await browser.action.setBadgeText({ text: latest ? "新" : "" });
  if (latest) {
    await browser.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
    await browser.action.setBadgeTextColor?.({ color: "#ffffff" });
  }
  await browser.action.setTitle({ title: latest ? `Verbatim · 有新版本 ${latest}` : "Verbatim" });
}

/** Asks the configured server for its release, stores what it said and updates the badge. */
export async function checkForUpdate(): Promise<UpdateStatus> {
  const { serverOrigin } = await readSettings();
  const release = await fetchRelease(serverOrigin);
  // Switched servers meanwhile: this answer is about the previous one, and a new check is on its way.
  if ((await readSettings()).serverOrigin === serverOrigin) {
    const stored = await browser.storage.local.get(RELEASE_KEY);
    const check = nextCheck(stored[RELEASE_KEY], serverOrigin, release, new Date().toISOString());
    await browser.storage.local.set({ [RELEASE_KEY]: check });
  }
  const status = await readUpdate();
  await showBadge(status);
  return status;
}

/** Alarms can be lost when the browser restarts; this one is created again only when missing. */
export async function ensureUpdateAlarm(): Promise<void> {
  if (await browser.alarms.get(UPDATE_ALARM)) return;
  await browser.alarms.create(UPDATE_ALARM, {
    delayInMinutes: EVERY_MINUTES,
    periodInMinutes: EVERY_MINUTES,
  });
}
