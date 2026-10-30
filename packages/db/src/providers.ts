import type { ProviderSlot } from "@verbatim/contract";
import type { Credentials } from "@verbatim/core";
import { and, eq } from "drizzle-orm";
import type { Conn } from "./open";
import { providerSettings } from "./schema";
import type { SecretBox } from "./secrets";
import { sponsorship } from "./sponsorship";

export type ProviderRow = typeof providerSettings.$inferSelect;

/** Associated data for a sealed key: a ciphertext only opens on the row it was written for. */
export function keyContext(userId: string, slot: ProviderSlot): string {
  return `provider:${userId}:${slot}`;
}

export function providerRows(conn: Conn, userId: string): ProviderRow[] {
  return conn.select().from(providerSettings).where(eq(providerSettings.userId, userId)).all();
}

export function providerRow(conn: Conn, userId: string, slot: ProviderSlot) {
  return conn
    .select()
    .from(providerSettings)
    .where(and(eq(providerSettings.userId, userId), eq(providerSettings.slot, slot)))
    .get();
}

export function saveProviderRow(conn: Conn, row: ProviderRow): void {
  conn
    .insert(providerSettings)
    .values(row)
    .onConflictDoUpdate({
      target: [providerSettings.userId, providerSettings.slot],
      set: {
        provider: row.provider,
        baseUrl: row.baseUrl,
        model: row.model,
        apiKeyCipher: row.apiKeyCipher,
        keyHint: row.keyHint,
        updatedAt: row.updatedAt,
      },
    })
    .run();
}

export function deleteProviderRow(conn: Conn, userId: string, slot: ProviderSlot): void {
  conn
    .delete(providerSettings)
    .where(and(eq(providerSettings.userId, userId), eq(providerSettings.slot, slot)))
    .run();
}

/** A slot as a person's jobs run it: the row it comes from, and whether that row is lent. */
export type EffectiveProvider = { row: ProviderRow; sponsored: boolean };

/**
 * The provider each slot runs on for a person: their own row where they filled the slot, else the
 * sponsor's while keys are lent (`Sponsorship` in the contract). The sponsor runs on their own
 * rows only. Whatever needs to know whether something is configured asks here, so that pages and
 * jobs cannot disagree.
 */
export function effectiveProviders(
  conn: Conn,
  userId: string,
): Map<ProviderSlot, EffectiveProvider> {
  const slots = new Map<ProviderSlot, EffectiveProvider>();
  const { sponsorId } = sponsorship(conn);
  if (sponsorId !== null && sponsorId !== userId) {
    for (const row of providerRows(conn, sponsorId)) slots.set(row.slot, { row, sponsored: true });
  }
  for (const row of providerRows(conn, userId)) slots.set(row.slot, { row, sponsored: false });
  return slots;
}

/** Whether the person's notes can be written: an `llm` of their own, or a lent one. */
export function hasLlm(conn: Conn, userId: string): boolean {
  return effectiveProviders(conn, userId).has("llm");
}

/**
 * Decrypts the key one slot runs on for a single call, and says whether it is lent. Callers must
 * not keep or log the result. A key is sealed for its owner's row, so a lent one opens with the
 * sponsor's context.
 */
export function resolveCredentials(
  conn: Conn,
  box: SecretBox,
  userId: string,
  slot: ProviderSlot,
): { credentials: Credentials; sponsored: boolean } | null {
  const found = effectiveProviders(conn, userId).get(slot);
  if (!found) return null;
  const { row, sponsored } = found;
  return {
    credentials: {
      provider: row.provider,
      baseUrl: row.baseUrl,
      model: row.model,
      apiKey: box.open(row.apiKeyCipher, keyContext(row.userId, row.slot)),
    },
    sponsored,
  };
}
