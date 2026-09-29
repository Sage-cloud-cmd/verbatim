import { sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Placeholder so the domain schema can reference `user.id`.
 * The server lane replaces this whole file with the output of the Better Auth CLI
 * (`user`, `session`, `account`, `verification`, admin-plugin columns, api-key table).
 */
export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
});
