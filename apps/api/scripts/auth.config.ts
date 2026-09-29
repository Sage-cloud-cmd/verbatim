// Input for the Better Auth CLI, which writes packages/db/src/auth-schema.ts. Regenerate after
// changing auth plugins (from apps/api):
//   BETTER_AUTH_TELEMETRY=0 bunx auth@1.7.6 generate --config scripts/auth.config.ts \
//     --output ../../packages/db/src/auth-schema.ts --adapter drizzle --dialect sqlite -y
// then `bunx drizzle-kit generate` in packages/db.
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { authPlugins } from "../src/auth-plugins";

export const auth = betterAuth({
  database: drizzleAdapter({}, { provider: "sqlite" }),
  emailAndPassword: { enabled: true, disableSignUp: true },
  plugins: authPlugins(),
  telemetry: { enabled: false },
});
