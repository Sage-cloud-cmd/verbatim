import { asc, eq, sql } from "drizzle-orm";
import { session, user } from "./auth-schema";
import type { Conn } from "./open";

export type UserRow = typeof user.$inferSelect;

export function listUserRows(conn: Conn): UserRow[] {
  return conn.select().from(user).orderBy(asc(user.createdAt), asc(user.id)).all();
}

export function findUserRow(conn: Conn, id: string): UserRow | undefined {
  return conn.select().from(user).where(eq(user.id, id)).get();
}

export function findUserByEmail(conn: Conn, email: string): UserRow | undefined {
  return conn.select().from(user).where(eq(user.email, email.toLowerCase())).get();
}

export function countEnabledAdmins(conn: Conn): number {
  return (
    conn
      .select({ n: sql<number>`count(*)` })
      .from(user)
      .where(sql`${user.role} = 'admin' AND coalesce(${user.banned}, 0) = 0`)
      .get()?.n ?? 0
  );
}

export function updateUserRow(
  conn: Conn,
  id: string,
  set: { role?: string; banned?: boolean },
  now = Date.now(),
): void {
  const ban = set.banned === false ? { banReason: null, banExpires: null } : {};
  conn
    .update(user)
    .set({ ...set, ...ban, updatedAt: new Date(now) })
    .where(eq(user.id, id))
    .run();
}

/** Signs a person out everywhere, e.g. after they are disabled or their password is reset. */
export function deleteSessions(conn: Conn, userId: string): void {
  conn.delete(session).where(eq(session.userId, userId)).run();
}

/** Removes the account; sessions, videos, tokens and settings go with it (ON DELETE CASCADE). */
export function deleteUserRow(conn: Conn, id: string): void {
  conn.delete(user).where(eq(user.id, id)).run();
}
