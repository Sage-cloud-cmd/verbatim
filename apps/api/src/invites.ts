import { createHash, randomBytes } from "node:crypto";
import {
  type AcceptInviteRequest,
  type AdminInvite,
  type CreateInviteRequest,
  InviteCode,
  type InviteInfo,
  type InviteState,
  type Me,
} from "@verbatim/contract";
import { DomainError } from "@verbatim/core";
import {
  claimInviteUse,
  countOpenInvites,
  DAY_MS,
  type Db,
  findInvite,
  findUserByEmail,
  type InviteMember,
  type InviteRow,
  type InviteWithMaker,
  insertInvite,
  inviteByCodeHash,
  inviteMembers,
  listInvites,
  newId,
  recordInviteUse,
  releaseInviteUse,
  revokeInvite,
  type SecretBox,
  type UserRow,
} from "@verbatim/db";
import { createAccount, roleOf } from "./admin";
import type { Auth } from "./auth";
import { clientAddress, RateLimiter } from "./rate-limit";

/** Usable invitations one admin may have at once. */
export const MAX_OPEN_INVITES = 50;
/**
 * What one address may ask of the two join routes in a minute, whatever code it sends: plenty for
 * a room of friends behind one router, nothing for guessing codes.
 */
export const INVITE_REQUESTS_PER_MINUTE = 60;
/** Sign-up attempts one address may make in ten minutes. */
export const INVITE_ACCEPTS_PER_10_MINUTES = 30;

const EMAIL_TAKEN = "这个邮箱已经有账号了，直接登录就行";
const closed: Record<Exclude<InviteState, "open">, string> = {
  revoked: "这个邀请已经停用了",
  expired: "这个邀请已经过期了",
  used_up: "这个邀请的名额已经用完了",
};

function hashCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

/** What the sealed copy of a code is bound to, so it opens on its own row only. */
const sealContext = (inviteId: string) => `invite:${inviteId}`;

/**
 * Stopped comes before expired, expired before full. An invitation whose maker is no longer an
 * enabled admin counts as stopped: it carried their authority.
 */
export function inviteState({ invite, makerEnabled }: InviteWithMaker, now: number): InviteState {
  if (invite.revokedAt !== null || !makerEnabled) return "revoked";
  if (invite.expiresAt.getTime() <= now) return "expired";
  return invite.uses >= invite.maxUses ? "used_up" : "open";
}

/**
 * Invitations: the admin's side (`create`, `list`, `revoke`) and the join page's side (`admit`,
 * `byCode`, `info`, `accept`), where whoever holds the code is nobody yet. The code is never
 * logged or echoed; the database keeps its SHA-256 for lookup and a sealed copy, opened only to
 * show an admin the link again.
 */
export function createInvites(deps: {
  db: Db;
  auth: Auth;
  box: SecretBox;
  publicOrigin: string;
  /** Whether a new account continues into DeepTutor (the server is connected to one). */
  deeptutor: boolean;
  now?: () => number;
}) {
  const { db, auth, box, deeptutor } = deps;
  const now = deps.now ?? Date.now;
  const requests = new RateLimiter(INVITE_REQUESTS_PER_MINUTE, 60_000, now);
  const accepts = new RateLimiter(INVITE_ACCEPTS_PER_10_MINUTES, 10 * 60_000, now);

  function toAdminInvite(found: InviteWithMaker, joined: InviteMember[]): AdminInvite {
    const { invite } = found;
    const code = box.open(invite.codeCipher, sealContext(invite.id));
    return {
      id: invite.id,
      url: `${deps.publicOrigin}/join#${code}`,
      note: invite.note,
      state: inviteState(found, now()),
      maxUses: invite.maxUses,
      uses: invite.uses,
      createdAt: invite.createdAt.toISOString(),
      expiresAt: invite.expiresAt.toISOString(),
      joined,
    };
  }

  /** The invitation as it is now; it may have been swept since the request was let in. */
  function current(inviteId: string): InviteWithMaker {
    const found = findInvite(db, inviteId);
    if (!found) throw new DomainError("unauthorized", "邀请链接无效");
    return found;
  }

  function assertOpen(found: InviteWithMaker): void {
    const state = inviteState(found, now());
    if (state !== "open") throw new DomainError("forbidden", closed[state]);
  }

  return {
    /**
     * Counts a request to a join route against the address it comes from, before its code is
     * looked at: wrong codes and right ones cost the same.
     */
    admit(request: Request): void {
      if (!requests.take(clientAddress(request))) {
        throw new DomainError("limit_reached", "操作太频繁了，请过一分钟再试");
      }
    },

    /** The id of the invitation a code opens, in any state; null when malformed or unknown. */
    byCode(code: string | null): string | null {
      if (code === null || !InviteCode.safeParse(code).success) return null;
      return inviteByCodeHash(db, hashCode(code))?.invite.id ?? null;
    },

    info(inviteId: string): InviteInfo {
      const found = current(inviteId);
      return {
        state: inviteState(found, now()),
        inviterName: found.makerName,
        expiresAt: found.invite.expiresAt.toISOString(),
        deeptutor,
      };
    },

    /**
     * Makes one ordinary account through an open invitation and signs the browser in to it:
     * `cookies` are the `Set-Cookie` values Better Auth's own sign-in sets.
     */
    async accept(
      inviteId: string,
      input: AcceptInviteRequest,
      request: Request,
    ): Promise<{ me: Me; deeptutor: boolean; cookies: string[] }> {
      if (!accepts.take(clientAddress(request))) {
        throw new DomainError("limit_reached", "尝试太频繁了，请过几分钟再试");
      }
      assertOpen(current(inviteId));
      const email = input.email.toLowerCase();
      // Asked only of an open invitation: a dead link must not tell whether an email is known.
      if (findUserByEmail(db, email)) throw new DomainError("conflict", EMAIL_TAKEN);
      // The place is taken before the account is made, so of two people racing for the last one
      // only one gets an account. Nothing is awaited between the checks above and this.
      if (!claimInviteUse(db, inviteId, now())) {
        assertOpen(current(inviteId));
        throw new DomainError("forbidden", closed.used_up);
      }
      let row: UserRow;
      try {
        row = await createAccount(auth, db, {
          email,
          name: input.name,
          password: input.password,
          role: "member",
        });
      } catch (error) {
        releaseInviteUse(db, inviteId);
        // Someone else took this email while the account was being made.
        if (findUserByEmail(db, email)) throw new DomainError("conflict", EMAIL_TAKEN);
        throw error;
      }
      recordInviteUse(db, { inviteId, userId: row.id, usedAt: new Date(now()) });
      // A trusted server-side call (no request, so no origin check); the caller's headers give
      // the new session its browser and address, as a sign-in from the login page would.
      const signedIn = await auth.api.signInEmail({
        body: { email, password: input.password },
        headers: request.headers,
        returnHeaders: true,
      });
      return {
        me: { id: row.id, email: row.email, name: row.name, role: roleOf(row) },
        deeptutor,
        cookies: signedIn.headers.getSetCookie(),
      };
    },

    create(adminId: string, request: CreateInviteRequest): AdminInvite {
      const code = randomBytes(32).toString("base64url");
      const at = now();
      const id = newId();
      const invite: InviteRow = {
        id,
        createdBy: adminId,
        codeHash: hashCode(code),
        codeCipher: box.seal(code, sealContext(id)),
        note: request.note ?? null,
        maxUses: request.maxUses,
        uses: 0,
        createdAt: new Date(at),
        expiresAt: new Date(at + request.expiresInDays * DAY_MS),
        revokedAt: null,
      };
      db.transaction(
        (tx) => {
          if (countOpenInvites(tx, adminId, at) >= MAX_OPEN_INVITES) {
            throw new DomainError(
              "limit_reached",
              `最多同时有 ${MAX_OPEN_INVITES} 个还能用的邀请，先停用几个再建`,
            );
          }
          insertInvite(tx, invite);
        },
        { behavior: "immediate" },
      );
      return toAdminInvite(current(id), []);
    },

    /** Every invitation on the site, newest first, each with its link and who joined through it. */
    list(): AdminInvite[] {
      const members = inviteMembers(db);
      return listInvites(db).map((found) =>
        toAdminInvite(found, members.get(found.invite.id) ?? []),
      );
    },

    revoke(id: string): void {
      if (!revokeInvite(db, id, now())) throw new DomainError("not_found", "邀请不存在");
    },
  };
}

export type Invites = ReturnType<typeof createInvites>;
