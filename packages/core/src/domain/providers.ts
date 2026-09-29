import type { ProviderDraft, ProviderKind } from "@verbatim/contract";
import { DomainError } from "../ports/library";

/** Named providers have fixed endpoints; only `openai_compatible` needs (and keeps) a base URL. */
export function effectiveBaseUrl(draft: Pick<ProviderDraft, "provider" | "baseUrl">) {
  if (draft.provider !== "openai_compatible") return null;
  if (!draft.baseUrl) throw new DomainError("validation_failed", "OpenAI 兼容接口需要填写接口地址");
  return draft.baseUrl.replace(/\/+$/, "");
}

/**
 * Which key a draft runs with. A draft without a key may reuse the stored one only while the
 * provider and base URL are unchanged, so a stored key is never sent to a different endpoint.
 */
export function keySource(
  stored: { provider: ProviderKind; baseUrl: string | null } | null,
  draft: Pick<ProviderDraft, "provider" | "baseUrl" | "apiKey">,
): "draft" | "stored" {
  if (draft.apiKey !== undefined) return "draft";
  const sameEndpoint =
    stored !== null &&
    stored.provider === draft.provider &&
    stored.baseUrl === effectiveBaseUrl(draft);
  if (!sameEndpoint) throw new DomainError("validation_failed", "请填写 Key");
  return "stored";
}

/** The last four characters, or nothing for keys too short to hint at safely. */
export function keyHint(apiKey: string): string | null {
  return apiKey.length >= 12 ? apiKey.slice(-4) : null;
}
