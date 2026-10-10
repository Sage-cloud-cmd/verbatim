import type { AdminUser, Role } from "@verbatim/contract";
import { assertAccountChangeAllowed, DomainError, passwordWeakness } from "@verbatim/core";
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
import { removeVideoFiles } from "./library/library";
import type { SignInGuard } from "./sign-in-guard";

export function roleOf(row: { role?: string | null }): Role {
  return row.role === "admin" ? "admin" : "member";
}

function toAdminUser(row: UserRow): AdminUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: roleOf(row),
    disabled: row.banned === true,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Every way a password gets set for someone ends here; changing one's own goes through auth-gate. */
function assertHardToGuess(password: string, owner: { email: string; name: string }): void {
  const weak = passwordWeakness(password, owner);
  if (weak) throw new DomainError("validation_failed", `密码${weak}`);
}

/** Creates an account with a password. Used by the admin page and the `create-admin` command. */
export async function createAccount(
  auth: Auth,
  db: Db,
  input: { email: string; name: string; password: string; role: Role },
): Promise<UserRow> {
  if (findUserByEmail(db, input.email)) throw new DomainError("conflict", "这个邮箱已经有账号了");
  assertHardToGuess(input.password, input);
  // No headers: a trusted server-side call, which the admin plugin allows without a session.
  const { user } = await auth.api.createUser({
    body: { email: input.email, name: input.name, password: input.password, role: input.role },
  });
  const row = findUserRow(db, user.id);
  if (!row) throw new Error("created user not found");
  return row;
}

/** Replaces a password and signs the person out everywhere. */
export async function resetPassword(
  auth: Auth,
  db: Db,
  user: Pick<UserRow, "id" | "email" | "name">,
  password: string,
) {
  assertHardToGuess(password, user);
  const ctx = await auth.$context;
  await ctx.internalAdapter.updatePassword(user.id, await ctx.password.hash(password));
  deleteSessions(db, user.id);
}

/**
 * Account management for admins. Guards live in core (`assertAccountChangeAllowed`); this layer
 * adds the side effects: disabling signs a person out, deleting removes their files.
 */
export function createAdmin(deps: {
  db: Db;
  auth: Auth;
  paths: DataPaths;
  signInGuard: SignInGuard;
}) {
  const { db, auth, paths, signInGuard } = deps;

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
      return listUserRows(db).map(toAdminUser);
    },

    async create(input: { email: string; name: string; password: string }): Promise<AdminUser> {
      return toAdminUser(await createAccount(auth, db, { ...input, role: "member" }));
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
      return toAdminUser(target(id));
    },

    async setPassword(id: string, password: string): Promise<void> {
      const row = target(id);
      await resetPassword(auth, db, row, password);
      // Usually the person locked themself out trying the password they forgot.
      signInGuard.clear(row.email);
    },

    remove(actorId: string, id: string): void {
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
    },
  };
}

export type Admin = ReturnType<typeof createAdmin>;
