import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Conn } from "./open";
import { deeptutorAccounts } from "./schema";

export type DeepTutorAccountRow = typeof deeptutorAccounts.$inferSelect;

/** Associated data for a sealed DeepTutor password: it opens only on its own person's row. */
export function deeptutorPasswordContext(userId: string): string {
  return `deeptutor:${userId}`;
}

export function findDeepTutorAccount(conn: Conn, userId: string): DeepTutorAccountRow | undefined {
  return conn.select().from(deeptutorAccounts).where(eq(deeptutorAccounts.userId, userId)).get();
}

export function insertDeepTutorAccount(conn: Conn, row: DeepTutorAccountRow): void {
  conn.insert(deeptutorAccounts).values(row).run();
}

export function updateDeepTutorAccount(
  conn: Conn,
  userId: string,
  set: Partial<Omit<DeepTutorAccountRow, "userId" | "createdAt" | "updatedAt">>,
  now = Date.now(),
): void {
  conn
    .update(deeptutorAccounts)
    .set({ ...set, updatedAt: new Date(now) })
    .where(eq(deeptutorAccounts.userId, userId))
    .run();
}

export function deleteDeepTutorAccount(conn: Conn, userId: string): void {
  conn.delete(deeptutorAccounts).where(eq(deeptutorAccounts.userId, userId)).run();
}

/** Accounts that are set up and whose last open worked. */
export function countReadyDeepTutorAccounts(conn: Conn): number {
  return (
    conn
      .select({ n: sql<number>`count(*)` })
      .from(deeptutorAccounts)
      .where(and(isNotNull(deeptutorAccounts.readyAt), isNull(deeptutorAccounts.lastError)))
      .get()?.n ?? 0
  );
}
