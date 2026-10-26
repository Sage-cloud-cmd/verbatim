import type { ProviderSlot } from "@verbatim/contract";
import type { Credentials } from "@verbatim/core";
import { and, eq, inArray } from "drizzle-orm";
import type { Conn } from "./open";
import { providerSettings } from "./schema";
import type { SecretBox } from "./secrets";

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

/** `speakers` left out is off. */
export function saveProviderRow(
  conn: Conn,
  row: Omit<ProviderRow, "speakers" | "refusedDetail" | "refusedAt"> & { speakers?: boolean },
): void {
  conn
    .insert(providerSettings)
    .values({ ...row, speakers: row.speakers ?? false, refusedDetail: null, refusedAt: null })
    .onConflictDoUpdate({
      target: [providerSettings.userId, providerSettings.slot],
      set: {
        provider: row.provider,
        baseUrl: row.baseUrl,
        model: row.model,
        speakers: row.speakers ?? false,
        // Saved again: whatever refused it before is the person's to find out anew.
        refusedDetail: null,
        refusedAt: null,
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

/**
 * Moves one speech slot's whole setting into the other slot, in one transaction: with both filled
 * they trade places (先用 ⇄ 兜底); with only `from` filled it moves to `to`. Each key is opened
 * on the row it was sealed for and sealed again for the row it lands on, since a ciphertext only
 * opens on its own row. Everything else travels with its setting, the time it was saved too, so a
 * refusal noted later by a job that started before the move finds no row to mark rather than the
 * wrong one. False when `from` is empty.
 */
export function moveSpeechRow(
  conn: Conn,
  box: SecretBox,
  userId: string,
  from: "asr_primary" | "asr_backup",
): boolean {
  const to = from === "asr_primary" ? "asr_backup" : "asr_primary";
  return conn.transaction((tx) => {
    const moving = providerRow(tx, userId, from);
    if (!moving) return false;
    const staying = providerRow(tx, userId, to);
    const reseal = (row: ProviderRow, onto: ProviderSlot): ProviderRow => ({
      ...row,
      slot: onto,
      apiKeyCipher: box.seal(
        box.open(row.apiKeyCipher, keyContext(userId, row.slot)),
        keyContext(userId, onto),
      ),
    });
    tx.delete(providerSettings)
      .where(and(eq(providerSettings.userId, userId), inArray(providerSettings.slot, [from, to])))
      .run();
    tx.insert(providerSettings).values(reseal(moving, to)).run();
    if (staying) tx.insert(providerSettings).values(reseal(staying, from)).run();
    return true;
  });
}

export function hasLlm(conn: Conn, userId: string): boolean {
  return providerRow(conn, userId, "llm") !== undefined;
}

/** Decrypts one slot's key for a single call. Callers must not keep or log the result. */
export function loadCredentials(
  conn: Conn,
  box: SecretBox,
  userId: string,
  slot: ProviderSlot,
): Credentials | null {
  const row = providerRow(conn, userId, slot);
  if (!row) return null;
  return {
    provider: row.provider,
    baseUrl: row.baseUrl,
    model: row.model,
    apiKey: box.open(row.apiKeyCipher, keyContext(userId, slot)),
  };
}

/**
 * How a speech slot's last call went, for the settings page: `detail` when it was refused for its
 * account, null when it worked. Only the saving of the slot that was used is touched: a slot
 * saved again meanwhile keeps its fresh state.
 */
export function noteSlotRefusal(
  conn: Conn,
  userId: string,
  slot: ProviderSlot,
  slotSavedAt: number,
  detail: string | null,
  at: number,
): void {
  conn
    .update(providerSettings)
    .set({ refusedDetail: detail, refusedAt: detail === null ? null : new Date(at) })
    .where(
      and(
        eq(providerSettings.userId, userId),
        eq(providerSettings.slot, slot),
        eq(providerSettings.updatedAt, new Date(slotSavedAt)),
      ),
    )
    .run();
}
