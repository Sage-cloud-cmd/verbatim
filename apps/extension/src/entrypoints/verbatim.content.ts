import { ExtensionToPage, PageToExtension } from "@verbatim/contract";
import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";
import { BUILT_IN_SERVER_PATTERNS } from "../config";
import { answerPage, type BridgeDeps } from "../content/bridge";
import { normalizeServerOrigin } from "../lib/origin";
import { ask, contextLost, extensionAlive } from "../lib/runtime";

declare global {
  /** Retires the bridge already in the page, if it shares this one's globals. */
  var __verbatimBridgeRetire: (() => void) | undefined;
}

/** Tells a bridge that runs in another JS world (same DOM) to retire. */
const RETIRE_EVENT = "verbatim:bridge-retire";

/**
 * Pairing bridge on Verbatim's own pages (contract `PageToExtension` / `ExtensionToPage`). It relays
 * to the background worker, which decides; the token only ever travels page → extension.
 */
export default defineContentScript({
  matches: BUILT_IN_SERVER_PATTERNS,
  runAt: "document_start",
  main() {
    if (!normalizeServerOrigin(location.origin)) return;
    // When the extension is installed or updated, the background injects this bridge into the open
    // Verbatim tabs: beside the copy the manifest may also have put there, and the orphaned copy of
    // the previous version. The page takes the first answer, so only the newest copy listens.
    globalThis.__verbatimBridgeRetire?.();
    document.dispatchEvent(new CustomEvent(RETIRE_EVENT));

    const deps: BridgeDeps = {
      ask,
      alive: extensionAlive,
      lost: contextLost,
      version: () => browser.runtime.getManifest().version,
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const parsed = PageToExtension.safeParse(event.data);
      if (!parsed.success) return;
      void answerPage(parsed.data, deps).then((answer) => {
        if (answer) window.postMessage(ExtensionToPage.parse(answer), location.origin);
        // Orphaned by a reload or update: nothing it could say would be the extension's answer.
        else if (!extensionAlive()) retire();
      });
    };

    function retire(): void {
      window.removeEventListener("message", onMessage);
      document.removeEventListener(RETIRE_EVENT, retire);
      if (globalThis.__verbatimBridgeRetire === retire) {
        globalThis.__verbatimBridgeRetire = undefined;
      }
    }

    window.addEventListener("message", onMessage);
    globalThis.__verbatimBridgeRetire = retire;
    document.addEventListener(RETIRE_EVENT, retire);
  },
});
