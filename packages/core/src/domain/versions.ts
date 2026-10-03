const VERSION = /^\d+(\.\d+){0,3}$/;

/**
 * Whether `latest` is a later extension version than `installed`. Versions are what a Chrome
 * manifest allows: one to four dot-separated integers, compared part by part as numbers (0.2.10 is
 * after 0.2.9) with missing parts as zero (1.0 equals 1.0.0). Anything else is never newer, so a
 * garbled answer from the server cannot nag anyone to update.
 */
export function isNewerVersion(latest: string, installed: string): boolean {
  if (!VERSION.test(latest) || !VERSION.test(installed)) return false;
  const a = latest.split(".").map(Number);
  const b = installed.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}
