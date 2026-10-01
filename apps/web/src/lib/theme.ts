/**
 * Light or dark, picked under Settings → 账号 → 外观 and remembered per browser. "system"
 * follows the OS. The page reads it from `<html data-theme>`: dark styles live under
 * `[data-theme="dark"]`, never under `@media (prefers-color-scheme)`, so the choice can win.
 * index.html sets the attribute before first paint with the same rule; keep the two in step.
 */
export type ThemeChoice = "system" | "light" | "dark";

const KEY = "verbatim:theme";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

export function readTheme(): ThemeChoice {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Storage blocked (private window, site data off): follow the OS.
  }
  return "system";
}

function apply(choice: ThemeChoice) {
  const dark = choice === "dark" || (choice === "system" && systemDark.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  // The browser chrome around the page: the same colors as --bg.
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", dark ? "#000000" : "#f2f2f7");
}

export function setTheme(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // Not remembered, but this page still switches.
  }
  apply(choice);
}

/** Follow the OS while on "system", and pick up a choice made in another tab. */
export function installTheme() {
  apply(readTheme());
  systemDark.addEventListener("change", () => apply(readTheme()));
  window.addEventListener("storage", (event) => {
    if (event.key === KEY || event.key === null) apply(readTheme());
  });
}
