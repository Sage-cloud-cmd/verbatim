// Page ↔ browser extension over window.postMessage on our own origin (contract: PageToExtension /
// ExtensionToPage). The extension's content script relays to its background worker.
import { ExtensionToPage, type PageToExtension } from "@verbatim/contract";

export type ExtensionPresence = { paired: boolean; version: string };

function send(message: PageToExtension) {
  window.postMessage(message, window.location.origin);
}

function waitFor<T>(
  pick: (message: ExtensionToPage) => T | undefined,
  timeoutMs: number,
  onTick?: () => void,
  tickMs = 300,
): Promise<T | null> {
  return new Promise((resolve) => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const parsed = ExtensionToPage.safeParse(event.data);
      if (!parsed.success) return;
      const value = pick(parsed.data);
      if (value === undefined) return;
      finish(value);
    };
    const finish = (value: T | null) => {
      window.removeEventListener("message", onMessage);
      window.clearTimeout(timer);
      window.clearInterval(ticker);
      resolve(value);
    };
    window.addEventListener("message", onMessage);
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    const ticker = onTick ? window.setInterval(onTick, tickMs) : 0;
    onTick?.();
  });
}

/**
 * Whether the extension is installed (and paired), or null when nothing answers.
 * Pings a few times because the content script may attach a moment after the page.
 */
export function pingExtension(timeoutMs = 1_500): Promise<ExtensionPresence | null> {
  return waitFor(
    (m) => (m.type === "verbatim.present" ? { paired: m.paired, version: m.version } : undefined),
    timeoutMs,
    () => send({ type: "verbatim.ping" }),
  );
}

/** Hands a fresh extension token over; resolves the extension's verdict, or null on no answer. */
export function pairExtension(token: string, timeoutMs = 8_000): Promise<boolean | null> {
  const result = waitFor((m) => (m.type === "verbatim.pair_result" ? m.ok : undefined), timeoutMs);
  send({ type: "verbatim.pair", token });
  return result;
}
