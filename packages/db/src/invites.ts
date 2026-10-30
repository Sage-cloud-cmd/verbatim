import { and, asc, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { user } from "./auth-schema";
import type { Conn } from "./open";
import { invites, inviteUses } from "./schema";

export type InviteRow = typeof invites.$inferSelect;

/** An invitation with what it takes from whoever made it: their name, whether they still count. */
export type InviteWithMaker = { invite: InviteRow; makerName: string; makerEnabled: boolean };

/**
 * An invitation carries its maker's authority: it works only while they are an enabled admin.
 * One definition for reading (`makerEnabled`) and for claiming a place (`open`).
 */
const enabledAdmin = sql`${user.role} = 'admin' and coalesce(${user.banned}, 0) = 0`;

/** Usable at `now`: not revoked, not expired, a place left, its maker still an enabled admin. */
const open = (now: number) =>
  and(
    isNull(invites.revokedAt),
    gt(invites.expiresAt, new Date(now)),
    lt(invites.uses, invites.maxUses),
    sql`exists (select 1 from ${user} where ${user.id} = ${invites.createdBy} and ${enabledAdmin})`,
  );

const withMaker = {
  invite: invites,
  makerName: user.name,
  makerEnabled: sql<number>`${enabledAdmin}`.mapWith(Boolean),
};

export function insertInvite(conn: Conn, row: InviteRow): void {
  conn.insert(invites).values(row).run();
}

/** How many of one admin's invitations can still be used at `now`. */
export function countOpenInvites(conn: Conn, createdBy: string, now = Date.now()): number {
  return (
    conn
      .select({ n: sql<number>`count(*)` })
      .from(invites)
      .where(and(eq(invites.createdBy, createdBy), open(now)))
      .get()?.n ?? 0
  );
}

/** The invitation a code's hash belongs to, in any state. */
export function inviteByCodeHash(conn: Conn, codeHash: string): InviteWithMaker | undefined {
  return conn
    .select(withMaker)
    .from(invites)
    .innerJoin(user, eq(user.id, invites.createdBy))
    .where(eq(invites.codeHash, codeHash))
    .get();
}

export function findInvite(conn: Conn, id: string): InviteWithMaker | undefined {
  return conn
    .select(withMaker)
    .from(invites)
    .innerJoin(user, eq(user.id, invites.createdBy))
    .where(eq(invites.id, id))
    .get();
}

/** Every invitation on the site, newest first. */
export function listInvites(conn: Conn): InviteWithMaker[] {
  return conn
    .select(withMaker)
    .from(invites)
    .innerJoin(user, eq(user.id, invites.createdBy))
    .orderBy(desc(invites.createdAt), desc(invites.id))
    .all();
}

export type InviteMember = { id: string; name: string; email: string };

/** The accounts made through each invitation that still exist, oldest first. */
export function inviteMembers(conn: Conn): Map<string, InviteMember[]> {
  const rows = conn
    .select({ inviteId: inviteUses.inviteId, id: user.id, name: user.name, email: user.email })
    .from(inviteUses)
    .innerJoin(user, eq(user.id, inviteUses.userId))
    .orderBy(asc(inviteUses.usedAt), asc(user.id))
    .all();
  const members = new Map<string, InviteMember[]>();
  for (const { inviteId, ...member } of rows) {
    const list = members.get(inviteId);
    if (list) list.push(member);
    else members.set(inviteId, [member]);
  }
  return members;
}

/**
 * Takes one place of an invitation that is open at `now`, before the account is made: of two
 * people racing for the last place only one gets true. `releaseInviteUse` gives the place back
 * when making the account fails.
 */
export function claimInviteUse(conn: Conn, id: string, now = Date.now()): boolean {
  return (
    conn
      .update(invites)
      .set({ uses: sql`${invites.uses} + 1` })
      .where(and(eq(invites.id, id), open(now)))
      .returning({ id: invites.id })
      .all().length === 1
  );
}

export function releaseInviteUse(conn: Conn, id: string): void {
  conn
    .update(invites)
    .set({ uses: sql`${invites.uses} - 1` })
    .where(and(eq(invites.id, id), gt(invites.uses, 0)))
    .run();
}

/** Remembers which account a claimed place became. */
export function recordInviteUse(conn: Conn, row: typeof inviteUses.$inferInsert): void {
  conn.insert(inviteUses).values(row).run();
}

/** Stops an invitation; one already stopped keeps its first time. False when there is none. */
export function revokeInvite(conn: Conn, id: string, now = Date.now()): boolean {
  return (
    conn
      .update(invites)
      .set({ revokedAt: sql`coalesce(${invites.revokedAt}, ${now})` })
      .where(eq(invites.id, id))
      .returning({ id: invites.id })
      .all().length === 1
  );
}

/**
 * Removes invitations that expired or were revoked before `before`; returns how many. The record
 * of who joined through them goes too; the accounts stay.
 */
export function deleteInvitesEndedBefore(conn: Conn, before: Date): number {
  return conn
    .delete(invites)
    .where(or(lt(invites.expiresAt, before), lt(invites.revokedAt, before)))
    .returning({ id: invites.id })
    .all().length;
}
