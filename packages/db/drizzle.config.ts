import { defineConfig } from "drizzle-kit";

// `bunx drizzle-kit generate` writes SQL migrations to ./drizzle; openDatabase applies them on start.
export default defineConfig({
  dialect: "sqlite",
  schema: ["./src/schema.ts", "./src/auth-schema.ts"],
  out: "./drizzle",
});
