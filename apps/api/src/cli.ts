// Operator commands, run with the same VERBATIM_* environment as the API so they open the same
// database:
//   create-admin --email <邮箱> [--name <名字>]   asks for the password without echoing it
//   add-member   --email <邮箱> [--name <名字>]   the same for an ordinary account; prints
//                                                `created`, or `exists` and changes nothing
//   mcp-token    --email <邮箱> --name <令牌名>   prints a new MCP token and nothing else, for
//                                                piping into the client that will hold it; a
//                                                token of that name is replaced
// Passwords are read from one line of stdin when piped. `deploy/deeptutor/add-friend.sh` uses
// the last two to give a friend a Verbatim account wired into their DeepTutor.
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
import { createTokens } from "./tokens";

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

async function readNewPassword(prompt: string): Promise<string> {
  const password = await readHidden(prompt);
  if (!Password.safeParse(password).success) throw new Error("密码需要 10 到 200 个字符");
  if (process.stdin.isTTY && (await readHidden("再输入一次：")) !== password) {
    throw new Error("两次输入的密码不一样");
  }
  return password;
}

/** Runs one command against the API's own database and sign-in setup. */
async function withServer<T>(
  run: (ctx: { db: ReturnType<typeof openDatabase>; auth: ReturnType<typeof createAuth> }) => T,
): Promise<Awaited<T>> {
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
    return await run({ db, auth });
  } finally {
    db.$client.close();
  }
}

async function createAdmin(email: string, name: string): Promise<void> {
  const password = await readNewPassword("新管理员的密码（至少 10 个字符）：");
  await withServer(async ({ db, auth }) => {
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
  });
}

/** An ordinary account. One that already exists is left exactly as it is, password included. */
async function addMember(email: string, name: string): Promise<void> {
  const password = await readNewPassword("新账号的初始密码（至少 10 个字符）：");
  await withServer(async ({ db, auth }) => {
    if (findUserByEmail(db, email)) {
      console.log("exists");
      return;
    }
    await createAccount(auth, db, { email, name, password, role: "member" });
    console.log("created");
  });
}

/** Stdout carries the token and nothing else: it goes down a pipe, never to a terminal or a log. */
async function mcpToken(email: string, name: string): Promise<void> {
  await withServer(({ db }) => {
    const user = findUserByEmail(db, email);
    if (!user) throw new Error("没有这个邮箱的账号");
    const tokens = createTokens(db);
    for (const token of tokens.list(user.id)) {
      if (token.kind === "mcp" && token.name === name) tokens.remove(user.id, token.id);
    }
    process.stdout.write(`${tokens.create(user.id, { name, kind: "mcp" }).token}\n`);
  });
}

const USAGE = `用法：
  bun apps/api/src/cli.ts create-admin --email <邮箱> [--name <名字>]
  bun apps/api/src/cli.ts add-member --email <邮箱> [--name <名字>]
  bun apps/api/src/cli.ts mcp-token --email <邮箱> --name <令牌名>`;

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    args: Bun.argv.slice(2),
    allowPositionals: true,
    options: { email: { type: "string" }, name: { type: "string" } },
  });
  const command = positionals[0];
  if (!values.email || !["create-admin", "add-member", "mcp-token"].includes(command ?? "")) {
    console.error(USAGE);
    process.exit(2);
  }
  const parsed = z.email().safeParse(values.email.trim().toLowerCase());
  if (!parsed.success) throw new Error("邮箱格式不对");
  const email = parsed.data;
  const name = values.name?.trim();
  if (command === "mcp-token") {
    if (!name || name.length > 50) throw new Error("令牌名需要 1 到 50 个字符");
    await mcpToken(email, name);
  } else if (command === "add-member") {
    await addMember(email, name || email.split("@")[0] || "member");
  } else {
    await createAdmin(email, name || email.split("@")[0] || "admin");
  }
}

main().catch((error) => {
  console.error(error instanceof DomainError || error instanceof Error ? error.message : error);
  process.exit(1);
});
