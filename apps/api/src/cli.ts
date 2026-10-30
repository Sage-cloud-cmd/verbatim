// Operator commands. `bun apps/api/src/cli.ts create-admin --email <邮箱> [--name <名字>]`
// asks for the password without echoing it (or reads one line from stdin when piped).
// Run with the same VERBATIM_* environment as the API so it opens the same database.
import { parseArgs } from "node:util";
import { Password } from "@verbatim/contract";
import { DomainError } from "@verbatim/core";
import {
  deriveKey,
  findUserByEmail,
  loadServerSecret,
  openDatabase,
  updateUserRow,
} from "@verbatim/db";
import { z } from "zod";
import { createAccount, resetPassword } from "./admin";
import { createAuth } from "./auth";
import { apiConfig } from "./config";

async function readHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    for await (const line of console) return line;
    return "";
  }
  process.stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve) => {
    let value = "";
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          stdin.off("data", onData);
          stdin.setRawMode(false);
          stdin.pause();
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (char === "\u0003") process.exit(130);
        value = char === "\u007f" || char === "\b" ? value.slice(0, -1) : value + char;
      }
    };
    stdin.on("data", onData);
  });
}

async function createAdmin(email: string, name: string): Promise<void> {
  const password = await readHidden("新管理员的密码（至少 10 个字符）：");
  if (!Password.safeParse(password).success) throw new Error("密码需要 10 到 200 个字符");
  if (process.stdin.isTTY && (await readHidden("再输入一次：")) !== password) {
    throw new Error("两次输入的密码不一样");
  }

  const config = apiConfig();
  const db = openDatabase(config.dbPath);
  try {
    const secret = loadServerSecret(config.secretFile);
    const auth = createAuth({
      db,
      secret: deriveKey(secret, "better-auth").toString("base64url"),
      baseURL: config.publicOrigin,
      trustedOrigins: [config.publicOrigin],
    });
    const existing = findUserByEmail(db, email);
    if (existing) {
      // Also the recovery path: an existing account is promoted, re-enabled and gets this password.
      updateUserRow(db, existing.id, { role: "admin", banned: false });
      await resetPassword(auth, db, existing.id, password);
      console.log(`${email} 已经存在：已设为管理员、启用，并重设了密码。`);
    } else {
      await createAccount(auth, db, { email, name, password, role: "admin" });
      console.log(`已创建管理员 ${email}。`);
    }
  } finally {
    db.$client.close();
  }
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    args: Bun.argv.slice(2),
    allowPositionals: true,
    options: { email: { type: "string" }, name: { type: "string" } },
  });
  if (positionals[0] !== "create-admin" || !values.email) {
    console.error("用法：bun apps/api/src/cli.ts create-admin --email <邮箱> [--name <名字>]");
    process.exit(2);
  }
  const email = z.email().safeParse(values.email.trim().toLowerCase());
  if (!email.success) throw new Error("邮箱格式不对");
  await createAdmin(email.data, values.name?.trim() || email.data.split("@")[0] || "admin");
}

main().catch((error) => {
  console.error(error instanceof DomainError || error instanceof Error ? error.message : error);
  process.exit(1);
});
