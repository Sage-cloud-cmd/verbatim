import { browser } from "wxt/browser";
import { PREF_KEYS, type Prefs, prefsFrom, prefsPatch } from "../lib/prefs";

export async function readPrefs(): Promise<Prefs> {
  return prefsFrom(await browser.storage.local.get([...PREF_KEYS]));
}

/** Stores the valid fields of `patch` and answers what is stored now. */
export async function writePrefs(patch: unknown): Promise<Prefs> {
  const clean = prefsPatch(patch);
  if (Object.keys(clean).length > 0) await browser.storage.local.set(clean);
  return readPrefs();
}
