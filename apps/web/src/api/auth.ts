// Better Auth's own endpoints (/api/auth/*): sign-in, sign-out, password change, and the one of
// ours beside them. What they say when they refuse is put into words in ./authErrors.ts.
// Everything else goes through the contract client in ./client.ts.
import { createAuthClient } from "better-auth/react";
import type { AuthErrorLike } from "./authErrors";

export const authClient = createAuthClient({ basePath: "/api/auth" });

/**
 * Our own endpoint beside Better Auth's (apps/api auth-gate), for someone sign-in turned away
 * because their password is too easy to guess: replaces it without a session, after which they
 * sign in with the new one. It fails in Better Auth's shape.
 */
export async function replaceWeakPassword(input: {
  email: string;
  password: string;
  newPassword: string;
}): Promise<{ error: AuthErrorLike }> {
  const { error } = await authClient.$fetch("/replace-weak-password", {
    method: "POST",
    body: input,
  });
  return { error };
}
