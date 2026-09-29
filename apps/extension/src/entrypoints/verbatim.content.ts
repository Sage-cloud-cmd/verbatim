import { ExtensionToPage, PageToExtension } from "@verbatim/contract";
import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";
import { BUILT_IN_SERVER_PATTERNS } from "../config";
import { normalizeServerOrigin } from "../lib/origin";
import { ask } from "../lib/runtime";

/**
 * Pairing bridge on Verbatim's own pages (contract `PageToExtension` / `ExtensionToPage`). It relays
 * to the background worker, which decides; the token only ever travels page → extension.
 */
export default defineContentScript({
  matches: BUILT_IN_SERVER_PATTERNS,
  runAt: "document_start",
  main() {
    if (!normalizeServerOrigin(location.origin)) return;
    const reply = (message: ExtensionToPage) =>
      window.postMessage(ExtensionToPage.parse(message), location.origin);

    window.addEventListener("message", (event) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const parsed = PageToExtension.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === "verbatim.ping") {
        ask({ type: "bridge_status" })
          .then(({ paired }) =>
            reply({
              type: "verbatim.present",
              paired,
              version: browser.runtime.getManifest().version,
            }),
          )
          .catch(() => undefined);
      } else {
        ask({ type: "bridge_pair", token: message.token })
          .then(({ ok }) => reply({ type: "verbatim.pair_result", ok }))
          .catch(() => reply({ type: "verbatim.pair_result", ok: false }));
      }
    });
  },
});
