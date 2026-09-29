import type { TokenKind } from "@verbatim/contract";
import { and, asc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { user } from "./auth-schema";
import type { Conn } from "./open";
import { accessTokens } from "./schema";

export type TokenRow = typeof accessTokens.$inferSelect;

/** How often `lastUsedAt` may be written per token; reads on every request stay write-free. */
export const TOKEN_TOUCH_INTERVAL_MS = 60_000;

export function insertToken(conn: Conn, row: TokenRow): void {
  conn.insert(accessTokens).values(row).run();
}

export function listTokenRows(conn: Conn, userId: string): TokenRow[] {
  return conn
    .select()
    .from(accessTokens)
    .where(eq(accessTokens.userId, userId))
    .orderBy(asc(accessTokens.createdAt), asc(accessTokens.id))
    .all();
}

export function countTokens(conn: Conn, userId: string, kind: TokenKind): number {
  return (
    conn
      .select({ n: sql<number>`count(*)` })
      .from(accessTokens)
      .where(and(eq(accessTokens.userId, userId), eq(accessTokens.kind, kind)))
      .get()?.n ?? 0
  );
}

export function deleteTokenRow(conn: Conn, userId: string, id: string): boolean {
  return (
    conn
      .delete(accessTokens)
      .where(and(eq(accessTokens.userId, userId), eq(accessTokens.id, id)))
      .returning({ id: accessTokens.id })
      .all().length === 1
  );
}

/** The owner of a live token of this kind; disabled accounts own nothing. */
export function tokenOwner(conn: Conn, kind: TokenKind, tokenHash: string) {
  return conn
    .select({
      id: accessTokens.id,
      userId: accessTokens.userId,
      lastUsedAt: accessTokens.lastUsedAt,
    })
    .from(accessTokens)
    .innerJoin(user, eq(user.id, accessTokens.userId))
    .where(
      and(
        eq(accessTokens.tokenHash, tokenHash),
        eq(accessTokens.kind, kind),
        sql`coalesce(${user.banned}, 0) = 0`,
      ),
    )
    .get();
}

/** Records use, at most once per interval even with concurrent requests. */
export function touchToken(conn: Conn, id: string, now = Date.now()): void {
  conn
    .update(accessTokens)
    .set({ lastUsedAt: new Date(now) })
    .where(
      and(
        eq(accessTokens.id, id),
        or(
          isNull(accessTokens.lastUsedAt),
          lt(accessTokens.lastUsedAt, new Date(now - TOKEN_TOUCH_INTERVAL_MS)),
        ),
      ),
    )
    .run();
}
