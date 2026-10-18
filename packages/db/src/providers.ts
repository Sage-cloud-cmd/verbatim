import type { ProviderSlot } from "@verbatim/contract";
import type { Credentials } from "@verbatim/core";
import { and, eq } from "drizzle-orm";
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
  row: Omit<ProviderRow, "speakers"> & { speakers?: boolean },
): void {
  conn
    .insert(providerSettings)
    .values({ ...row, speakers: row.speakers ?? false })
    .onConflictDoUpdate({
      target: [providerSettings.userId, providerSettings.slot],
      set: {
        provider: row.provider,
        baseUrl: row.baseUrl,
        model: row.model,
        speakers: row.speakers ?? false,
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
