import { admin } from "better-auth/plugins/admin";
import { adminAc, userAc } from "better-auth/plugins/admin/access";

function adminPlugin() {
  return admin({
    defaultRole: "member",
    adminRoles: ["admin"],
    roles: { admin: adminAc, member: userAc },
  });
}

/**
 * The admin plugin supplies `role` and `banned` on users (banned = the contract's `disabled`) and
 * refuses sign-in for banned users. Roles map one-to-one onto the contract's `admin` / `member`.
 * Access tokens are Verbatim's own table (packages/db `access_tokens`), not the api-key plugin.
 * Kept apart from auth.ts so the Better Auth CLI can load it without a database. Returns a tuple
 * type: Better Auth infers the plugin's user fields from the element types.
 */
export function authPlugins(): [ReturnType<typeof adminPlugin>] {
  return [adminPlugin()];
}
