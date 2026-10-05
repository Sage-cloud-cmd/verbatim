// Installing the site to the home screen. Chrome and Edge on Android offer their own install
// dialog through `beforeinstallprompt`, which fires once per page load and maybe before the phone
// page is open: this module listens from the moment it loads (the route file imports it) and keeps
// the event until the page asks for it. Safari has no such event; the page shows steps instead.
import { useSyncExternalStore } from "react";
import { useMediaQuery } from "../../lib/useMediaQuery";

type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

let pending: InstallPrompt | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    pending = event as InstallPrompt;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    pending = null;
    emit();
  });
}

/** The browser's install dialog, when it offers one; null otherwise (and after it was used). */
export function useInstallPrompt(): (() => Promise<boolean>) | null {
  const available = useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => pending !== null,
  );
  if (!available) return null;
  return async () => {
    const event = pending;
    if (!event) return false;
    // The event can be used once.
    pending = null;
    emit();
    await event.prompt();
    return (await event.userChoice).outcome === "accepted";
  };
}

/** Opened from the home screen (an installed site), where adding it again makes no sense. */
export function useStandalone(): boolean {
  const standalone = useMediaQuery("(display-mode: standalone)");
  return standalone || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
