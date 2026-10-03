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

/**
 * The verdict on a pairing, from every answer that comes in. A page can still hold the bridge of an
 * extension version that has since been replaced; it cannot reach its worker any more and says no.
 * So a yes wins at once, a no waits `graceMs` for a yes from the live bridge, and null means that
 * nothing answered within `timeoutMs`. `listen` subscribes to answers and returns its unsubscribe.
 */
export function settlePairing(
  listen: (onAnswer: (ok: boolean) => void) => () => void,
  timeoutMs: number,
  graceMs = 1_000,
): Promise<boolean | null> {
  return new Promise((resolve) => {
    let done = false;
    let refused = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    let stop: (() => void) | undefined;
    const finish = (value: boolean | null) => {
      if (done) return;
      done = true;
      stop?.();
      clearTimeout(timer);
      clearTimeout(grace);
      resolve(value);
    };
    const timer = setTimeout(() => finish(refused ? false : null), timeoutMs);
    stop = listen((ok) => {
      if (ok) finish(true);
      else if (!refused) {
        refused = true;
        grace = setTimeout(() => finish(false), graceMs);
      }
    });
    if (done) stop();
  });
}

/** Hands a fresh extension token over; resolves the extension's verdict, or null on no answer. */
export function pairExtension(token: string, timeoutMs = 8_000): Promise<boolean | null> {
  const result = settlePairing((onAnswer) => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const parsed = ExtensionToPage.safeParse(event.data);
      if (parsed.success && parsed.data.type === "verbatim.pair_result") onAnswer(parsed.data.ok);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, timeoutMs);
  send({ type: "verbatim.pair", token });
  return result;
}
