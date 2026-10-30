import type { AdminUser, DeepTutorAccountState, Role } from "@verbatim/contract";
import { assertAccountChangeAllowed, DomainError } from "@verbatim/core";
import {
  countEnabledAdmins,
  type DataPaths,
  type Db,
  deleteSessions,
  deleteUserRow,
  findUserByEmail,
  findUserRow,
  listUserRows,
  type UserRow,
  updateUserRow,
  videoIdsOf,
} from "@verbatim/db";
import type { Auth } from "./auth";
import type { DeepTutor } from "./deeptutor";
import { removeVideoFiles } from "./library/library";

export function roleOf(row: { role?: string | null }): Role {
  return row.role === "admin" ? "admin" : "member";
}

function toAdminUser(row: UserRow, deeptutor: DeepTutorAccountState): AdminUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: roleOf(row),
    disabled: row.banned === true,
    createdAt: row.createdAt.toISOString(),
    deeptutor,
  };
}

/** Creates an account with a password. Used by the admin page and the `create-admin` command. */
export async function createAccount(
  auth: Auth,
  db: Db,
  input: { email: string; name: string; password: string; role: Role },
): Promise<UserRow> {
  if (findUserByEmail(db, input.email)) throw new DomainError("conflict", "这个邮箱已经有账号了");
  // No headers: a trusted server-side call, which the admin plugin allows without a session.
  const { user } = await auth.api.createUser({
    body: { email: input.email, name: input.name, password: input.password, role: input.role },
  });
  const row = findUserRow(db, user.id);
  if (!row) throw new Error("created user not found");
  return row;
}

/** Replaces a password and signs the person out everywhere. */
export async function resetPassword(auth: Auth, db: Db, userId: string, password: string) {
  const ctx = await auth.$context;
  await ctx.internalAdapter.updatePassword(userId, await ctx.password.hash(password));
  deleteSessions(db, userId);
}

/**
 * Account management for admins. Guards live in core (`assertAccountChangeAllowed`); this layer
 * adds the side effects: disabling signs a person out, deleting removes their files and the
 * DeepTutor account Verbatim kept for them.
 */
export function createAdmin(deps: {
  db: Db;
  auth: Auth;
  paths: DataPaths;
  deeptutor: Pick<DeepTutor, "accountState" | "leaving">;
}) {
  const { db, auth, paths, deeptutor } = deps;
  const adminUser = (row: UserRow) => toAdminUser(row, deeptutor.accountState(row.id));

  function target(id: string): UserRow {
    const row = findUserRow(db, id);
    if (!row) throw new DomainError("not_found", "账号不存在");
    return row;
  }

  function guard(
    actorId: string,
    row: UserRow,
    change: Parameters<typeof assertAccountChangeAllowed>[0]["change"],
  ) {
    assertAccountChangeAllowed({
      actorId,
      target: { id: row.id, role: roleOf(row), disabled: row.banned === true },
      change,
      enabledAdmins: countEnabledAdmins(db),
    });
  }

  return {
    list(): AdminUser[] {
      return listUserRows(db).map(adminUser);
    },

    /** One account as the list shows it; `not_found` for nobody. */
    get(id: string): AdminUser {
      return adminUser(target(id));
    },

    async create(input: { email: string; name: string; password: string }): Promise<AdminUser> {
      return adminUser(await createAccount(auth, db, { ...input, role: "member" }));
    },

    update(actorId: string, id: string, change: { role?: Role; disabled?: boolean }): AdminUser {
      db.transaction(
        (tx) => {
          const row = target(id);
          guard(actorId, row, { kind: "update", ...change });
          updateUserRow(tx, id, {
            ...(change.role ? { role: change.role } : {}),
            ...(change.disabled === undefined ? {} : { banned: change.disabled }),
          });
          if (change.disabled) deleteSessions(tx, id);
        },
        { behavior: "immediate" },
      );
      return adminUser(target(id));
    },

    async setPassword(id: string, password: string): Promise<void> {
      target(id);
      await resetPassword(auth, db, id, password);
    },

    remove(actorId: string, id: string): void {
      // Asked before the account goes: its DeepTutor row goes with it.
      const left = deeptutor.leaving(id);
      const videoIds = db.transaction(
        (tx) => {
          const row = target(id);
          guard(actorId, row, { kind: "delete" });
          const ids = videoIdsOf(tx, id);
          deleteUserRow(tx, id);
          return ids;
        },
        { behavior: "immediate" },
      );
      for (const videoId of videoIds) removeVideoFiles(paths, videoId);
      left();
    },
  };
}

export type Admin = ReturnType<typeof createAdmin>;
