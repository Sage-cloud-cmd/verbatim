import type {
  ModelList,
  ProviderDraft,
  ProviderModelsRequest,
  ProviderSettings,
  ProviderSlot,
  ProviderTestFailure,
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
  VENDORS,
} from "@verbatim/core";
import {
  type Db,
  keyContext,
  moveSpeechRow,
  promoteLoneBackup,
  providerRow,
  providerRows,
  removeProviderRow,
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
    // A 兜底 without a 先用 (deleted before deleting moved it up) is shown, used and added to as
    // the 先用 it already is in practice: the worker tries it first anyway.
    // A key that no longer opens (the server's secret changed) must not keep the page from
    // loading: the setting then stays where it is, to be deleted or saved again there.
    try {
      promoteLoneBackup(db, box, userId);
    } catch {}
    const rows = providerRows(db, userId).sort(
      (a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot),
    );
    return {
      slots: rows.map((row) => ({
        slot: row.slot,
        provider: row.provider,
        baseUrl: row.baseUrl,
        model: row.model,
        speakers: row.speakers,
        refused:
          row.refusedDetail && row.refusedAt
            ? { detail: row.refusedDetail, at: row.refusedAt.toISOString() }
            : null,
        keyHint: row.keyHint || null,
        updatedAt: row.updatedAt.toISOString(),
      })),
    };
  }

  /** Telling who speaks when exists only on 百炼's speech slots. */
  const offersSpeakers = (slot: ProviderSlot, provider: ProviderDraft["provider"]) =>
    slot !== "llm" && provider === "dashscope";

  /**
   * Speech-only providers (火山引擎豆包语音, ElevenLabs) cannot write notes: saved into the notes
   * slot they would only ever fail there, so they are refused up front.
   */
  function checkUse(slot: ProviderSlot, draft: Pick<ProviderDraft, "provider">): void {
    if (slot !== "llm") return;
    const only = VENDORS.find((v) => v.provider === draft.provider && !v.uses.includes("llm"));
    if (only)
      throw new DomainError("validation_failed", `${only.name}只能用于语音识别，不能写笔记`);
  }

  /** Refused before any save or call, so a key is never pointed at an internal address. */
  function publicBaseUrl(draft: ProviderDraft): string | null {
    const base = effectiveBaseUrl(draft);
    if (base === null) return null;
    const checked = checkBaseUrl(base);
    if (!checked.ok) throw new DomainError("validation_failed", checked.reason);
    return checked.base;
  }

  /**
   * What a draft runs with. Its key is the one typed into it, the slot's own stored one, or the
   * one stored in the slot the draft names: `keySource` decides, looking only at this person's
   * slots and only at a slot stored for the draft's very endpoint. `kept`: the slot's own stored
   * key is the one in use, so saving leaves it as it is.
   */
  function credentials(
    userId: string,
    slot: ProviderSlot,
    draft: ProviderDraft,
  ): { creds: Credentials; kept: boolean } {
    checkUse(slot, draft);
    const baseUrl = publicBaseUrl(draft);
    // A slot a draft names is one of the caller's own three, whoever else has that slot filled.
    const mine = (asked: ProviderSlot) => providerRow(db, userId, asked);
    const source = keySource(slot, draft, mine);
    let apiKey = draft.apiKey as string;
    if (source.from === "stored") {
      const holder = mine(source.slot);
      apiKey = box.open(
        (holder as NonNullable<typeof holder>).apiKeyCipher,
        keyContext(userId, source.slot),
      );
    }
    return {
      creds: { provider: draft.provider, baseUrl, model: draft.model, apiKey },
      kept: source.from === "stored" && source.slot === slot,
    };
  }

  function admitCall(userId: string): void {
    if (!calls.take(userId)) throw new DomainError("limit_reached", "测试太频繁了，请一分钟后再试");
  }

  /**
   * A settings-page call to the provider, rate limited and bounded by `CALL_TIMEOUT_MS`. Whatever
   * the adapter throws becomes a reason for the page, judged by its code alone: its text could
   * quote the request, key included, and `app.onError` would log it.
   */
  async function providerCall<T>(
    userId: string,
    call: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | { ok: false; reason: ProviderTestFailure }> {
    admitCall(userId);
    const signal = AbortSignal.timeout(CALL_TIMEOUT_MS);
    try {
      return await call(signal);
    } catch (error) {
      if (signal.aborted) return { ok: false, reason: "timeout" };
      if (error instanceof JobFailure) {
        if (error.code.endsWith("_auth_failed")) return { ok: false, reason: "auth_failed" };
        if (error.code.endsWith("_quota_exceeded")) return { ok: false, reason: "quota_exceeded" };
        if (error.code === "timed_out") return { ok: false, reason: "timeout" };
      }
      return { ok: false, reason: "unreachable" };
    }
  }

  return {
    get: settings,

    put(userId: string, slot: ProviderSlot, draft: ProviderDraft): ProviderSettings {
      const { creds, kept } = credentials(userId, slot, draft);
      const stored = kept ? providerRow(db, userId, slot) : undefined;
      saveProviderRow(db, {
        userId,
        slot,
        provider: creds.provider,
        baseUrl: creds.baseUrl,
        model: creds.model,
        speakers: offersSpeakers(slot, creds.provider) && draft.speakers === true,
        // A typed key, and one taken over from another slot, is sealed for this slot: a
        // ciphertext only opens on the row it was written for.
        apiKeyCipher: stored?.apiKeyCipher ?? box.seal(creds.apiKey, keyContext(userId, slot)),
        keyHint: stored ? stored.keyHint : (keyHint(creds.apiKey) ?? ""),
        updatedAt: new Date(now()),
      });
      return settings(userId);
    },

    /**
     * Deleting 先用 while a 兜底 is stored moves the 兜底 up (`removeProviderRow`): the speech
     * list never starts with a hole, and whatever is added next becomes the 兜底.
     */
    remove(userId: string, slot: ProviderSlot): ProviderSettings {
      removeProviderRow(db, box, userId, slot);
      return settings(userId);
    },

    /** 先用 ⇄ 兜底. Both must be stored: one alone has nothing to trade places with. */
    swapSpeech(userId: string): ProviderSettings {
      if (!providerRow(db, userId, "asr_primary") || !providerRow(db, userId, "asr_backup"))
        throw new DomainError("validation_failed", "要先配好两家语音识别，才能调换先后");
      moveSpeechRow(db, box, userId, "asr_primary");
      return settings(userId);
    },

    async test(
      userId: string,
      slot: ProviderSlot,
      draft: ProviderDraft,
    ): Promise<ProviderTestResult> {
      const { creds } = credentials(userId, slot, draft);
      return providerCall(userId, (signal) => platforms.testProvider(slot, creds, signal));
    },

    async models(
      userId: string,
      slot: ProviderSlot,
      draft: ProviderModelsRequest,
    ): Promise<ModelList> {
      // No model is chosen yet; adapters list models without one.
      const { creds } = credentials(userId, slot, { ...draft, model: "" });
      return providerCall(userId, (signal) => platforms.listModels(slot, creds, signal));
    },
  };
}

export type Providers = ReturnType<typeof createProviders>;
