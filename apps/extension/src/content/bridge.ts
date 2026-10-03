import type { ExtensionToPage, PageToExtension } from "@verbatim/contract";
import type { BackgroundRequest, BackgroundResponse } from "../lib/messages";

export type BridgeDeps = {
  ask: <M extends BackgroundRequest>(message: M) => Promise<BackgroundResponse[M["type"]]>;
  /** False once this copy is orphaned by an extension reload or update. */
  alive: () => boolean;
  /** Whether a failed `ask` means this copy is orphaned rather than the extension saying no. */
  lost: (error: unknown) => boolean;
  version: () => string;
};

/**
 * The pairing bridge's answer to one page message, or null for none. An orphaned copy never
 * answers: the page takes the first answer it gets, and a refusal makes it delete the token it has
 * just created — while the live copy beside the orphan would have said yes.
 */
export async function answerPage(
  message: PageToExtension,
  deps: BridgeDeps,
): Promise<ExtensionToPage | null> {
  if (!deps.alive()) return null;
  if (message.type === "verbatim.ping") {
    try {
      const { paired } = await deps.ask({ type: "bridge_status" });
      return { type: "verbatim.present", paired, version: deps.version() };
    } catch {
      return null;
    }
  }
  try {
    const { ok } = await deps.ask({ type: "bridge_pair", token: message.token });
    return { type: "verbatim.pair_result", ok };
  } catch (error) {
    return deps.lost(error) ? null : { type: "verbatim.pair_result", ok: false };
  }
}
