import type {
  ModelList,
  ProviderDraft,
  ProviderModelsRequest,
  ProviderSettings,
  ProviderSlot,
  ProviderTestResult,
} from "@verbatim/contract";
import {
  type Credentials,
  DomainError,
  effectiveBaseUrl,
  JobFailure,
  keyHint,
  keySource,
  type Platforms,
} from "@verbatim/core";
import {
  type Db,
  deleteProviderRow,
  keyContext,
  providerRow,
  providerRows,
  type SecretBox,
  saveProviderRow,
} from "@verbatim/db";
import { checkBaseUrl } from "@verbatim/platforms";
import { RateLimiter } from "./rate-limit";

/** Tests and model lists answer within this, whatever the provider does. */
const CALL_TIMEOUT_MS = 20_000;
const SLOT_ORDER: ProviderSlot[] = ["asr_primary", "asr_backup", "llm"];

/**
 * Each person's own ASR / LLM keys. Keys are sealed at rest, opened only for the call that needs
 * them, and never returned: responses carry at most the last four characters.
 */
export function createProviders(deps: {
  db: Db;
  box: SecretBox;
  platforms: Platforms;
  now?: () => number;
}) {
  const { db, box, platforms } = deps;
  const now = deps.now ?? Date.now;
  const calls = new RateLimiter(10, 60_000, now);

  function settings(userId: string): ProviderSettings {
    const rows = providerRows(db, userId).sort(
      (a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot),
    );
    return {
      slots: rows.map((row) => ({
        slot: row.slot,
        provider: row.provider,
        baseUrl: row.baseUrl,
        model: row.model,
        keyHint: row.keyHint || null,
        updatedAt: row.updatedAt.toISOString(),
      })),
    };
  }

  /** Refused before any save or call, so a key is never pointed at an internal address. */
  function publicBaseUrl(draft: ProviderDraft): string | null {
    const base = effectiveBaseUrl(draft);
    if (base === null) return null;
    const checked = checkBaseUrl(base);
    if (!checked.ok) throw new DomainError("validation_failed", checked.reason);
    return checked.base;
  }

  function credentials(userId: string, slot: ProviderSlot, draft: ProviderDraft): Credentials {
    const stored = providerRow(db, userId, slot);
    const baseUrl = publicBaseUrl(draft);
    const apiKey =
      keySource(stored ?? null, draft) === "draft"
        ? (draft.apiKey as string)
        : box.open((stored as NonNullable<typeof stored>).apiKeyCipher, keyContext(userId, slot));
    return { provider: draft.provider, baseUrl, model: draft.model, apiKey };
  }

  function admitCall(userId: string): void {
    if (!calls.take(userId)) throw new DomainError("limit_reached", "测试太频繁了，请一分钟后再试");
  }

  return {
    get: settings,

    put(userId: string, slot: ProviderSlot, draft: ProviderDraft): ProviderSettings {
      const creds = credentials(userId, slot, draft);
      const stored = providerRow(db, userId, slot);
      const fresh = draft.apiKey !== undefined;
      saveProviderRow(db, {
        userId,
        slot,
        provider: creds.provider,
        baseUrl: creds.baseUrl,
        model: creds.model,
        apiKeyCipher: fresh
          ? box.seal(creds.apiKey, keyContext(userId, slot))
          : (stored?.apiKeyCipher ?? ""),
        keyHint: fresh ? (keyHint(creds.apiKey) ?? "") : (stored?.keyHint ?? ""),
        updatedAt: new Date(now()),
      });
      return settings(userId);
    },

    remove(userId: string, slot: ProviderSlot): ProviderSettings {
      deleteProviderRow(db, userId, slot);
      return settings(userId);
    },

    async test(
      userId: string,
      slot: ProviderSlot,
      draft: ProviderDraft,
    ): Promise<ProviderTestResult> {
      const creds = credentials(userId, slot, draft);
      admitCall(userId);
      const signal = AbortSignal.timeout(CALL_TIMEOUT_MS);
      try {
        return await platforms.testProvider(slot, creds, signal);
      } catch (error) {
        if (signal.aborted) return { ok: false, reason: "timeout" };
        if (error instanceof JobFailure) {
          if (error.code.endsWith("_auth_failed")) return { ok: false, reason: "auth_failed" };
          if (error.code.endsWith("_quota_exceeded"))
            return { ok: false, reason: "quota_exceeded" };
          if (error.code === "timed_out") return { ok: false, reason: "timeout" };
        }
        return { ok: false, reason: "unreachable" };
      }
    },

    async models(
      userId: string,
      slot: ProviderSlot,
      draft: ProviderModelsRequest,
    ): Promise<ModelList> {
      // No model is chosen yet; adapters list models without one.
      const creds = credentials(userId, slot, { ...draft, model: "" });
      admitCall(userId);
      const signal = AbortSignal.timeout(CALL_TIMEOUT_MS);
      try {
        return await platforms.listModels(slot, creds, signal);
      } catch (error) {
        // Fixed messages only: an adapter's error text could quote the request, key included.
        if (signal.aborted) throw new DomainError("internal", "服务商 20 秒内没有响应");
        if (error instanceof JobFailure && error.code.endsWith("_auth_failed")) {
          throw new DomainError("validation_failed", "服务商拒绝了这个 Key");
        }
        if (error instanceof JobFailure && error.code.endsWith("_quota_exceeded")) {
          throw new DomainError("limit_reached", "服务商提示额度不足");
        }
        throw new DomainError("internal", "获取模型列表失败");
      }
    },
  };
}

export type Providers = ReturnType<typeof createProviders>;
