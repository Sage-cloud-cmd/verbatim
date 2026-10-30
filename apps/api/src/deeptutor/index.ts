import { randomBytes } from "node:crypto";
import type {
  AdminDeepTutor,
  DeepTutorAccountState,
  DeepTutorStatus,
  OpenDeepTutorResponse,
} from "@verbatim/contract";
import { DomainError } from "@verbatim/core";
import {
  countReadyDeepTutorAccounts,
  type Db,
  type DeepTutorAccountRow,
  deeptutorPasswordContext,
  deleteDeepTutorAccount,
  deleteTokenRow,
  findDeepTutorAccount,
  findUserRow,
  insertDeepTutorAccount,
  type SecretBox,
  type UserRow,
  updateDeepTutorAccount,
} from "@verbatim/db";
import { roleOf } from "../admin";
import type { DeepTutorConfig } from "../config";
import { KeyedLock } from "../library/keyed-lock";
import { RateLimiter } from "../rate-limit";
import { MAX_TOKENS_PER_KIND, type Tokens } from "../tokens";
import {
  createDeepTutorClient,
  DeepTutorError,
  type DeepTutorRole,
  type Grant,
  isRefusal,
} from "./client";

/** The person's own MCP server in DeepTutor, and the Verbatim token wired into it. */
const MCP_SERVER = "Verbatim";
const MCP_TOKEN_NAME = "DeepTutor";
/** DeepTutor hands out 5 sign-in links a minute per person; staying under it keeps its refusal out of sight. */
const OPENS_PER_MINUTE = 4;

const NOT_CONNECTED = "这台服务器没有连接 DeepTutor";
const TOO_OFTEN = "打开得太频繁了，请一分钟后再试";
const FOREIGN_ADMIN =
  "DeepTutor 里已经有一个同名的管理员账号，Verbatim 不会接管它。请管理员在 DeepTutor 的用户管理里删掉它，或先把它改成普通用户，再重试";

type Account = DeepTutorAccountRow;
type AccountChange = Parameters<typeof updateDeepTutorAccount>[2];

/**
 * `rotate`: give the account a new password although it has one. `renew`: lend the models and set
 * the MCP server up again whatever is there. A plain open asks for neither; `repair` for both.
 */
type Mode = { rotate: boolean; renew: boolean };

/** DeepTutor refused the password Verbatim keeps for the account. */
class StalePassword extends Error {}
/** DeepTutor no longer has the account Verbatim keeps a row for. */
class Gone extends Error {}

const unavailable = (problem: string) => new DomainError("unavailable", problem);

/** 43 characters, URL-safe: within what DeepTutor takes (8 to 128) and what bcrypt hashes (72 bytes). */
const newPassword = () => randomBytes(32).toString("base64url");

/**
 * A call that did not work, as a sentence for the person waiting and for the admin page. A
 * `DomainError` already is one; anything that is not DeepTutor's doing is a bug and stays one.
 */
function explain(doing: string, error: unknown): DomainError {
  if (error instanceof DomainError) return error;
  if (!(error instanceof DeepTutorError)) throw error;
  switch (error.kind) {
    case "unreachable":
      return unavailable("连不上 DeepTutor，它可能没有在运行");
    case "timeout":
      return unavailable("DeepTutor 太久没有回应");
    case "invalid":
      return unavailable(`${doing}时，DeepTutor 的回答和预期的不一样（它的版本可能变了）`);
    case "http":
      return unavailable(
        `${doing}没有成功（DeepTutor 返回 ${error.status}${error.detail ? `：${error.detail}` : ""}）`,
      );
  }
}

async function attempt<T>(doing: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw explain(doing, error);
  }
}

function lendsModels(grant: Grant): boolean {
  const llm = (grant.models as { llm?: unknown } | null | undefined)?.llm;
  if (!Array.isArray(llm)) return false;
  return llm.some((item) => {
    const ids = (item as { model_ids?: unknown } | null)?.model_ids;
    return Array.isArray(ids) && ids.length > 0;
  });
}

/** What every method answers on a server that is connected to no DeepTutor. */
function disconnected(): DeepTutor {
  const refuse = async (): Promise<never> => {
    throw unavailable(NOT_CONNECTED);
  };
  return {
    status: () => ({ enabled: false, url: null, account: "none", problem: null }),
    open: refuse,
    adminStatus: async () => ({
      enabled: false,
      url: null,
      reachable: false,
      problem: null,
      lendableModels: 0,
      accounts: 0,
    }),
    repair: refuse,
    accountState: () => "none",
    leaving: () => () => {},
    settled: async () => {},
  };
}

/**
 * One account opens both: Verbatim keeps a DeepTutor account for every person, with a password
 * nobody else knows, and signs people in with DeepTutor's own one-time links (`DeepTutorStatus`
 * in the contract).
 *
 * An account is made ready in steps, each recorded as it works, so an attempt that fails picks up
 * where it stopped: the account itself, its role (a Verbatim admin is a DeepTutor admin, everyone
 * else an ordinary user), and for ordinary users the models an admin may lend and an MCP server
 * of their own pointing at their library. DeepTutor admins all work in the owner's workspace with
 * the owner's MCP server, so theirs get neither.
 *
 * Passwords and tokens are opened or made only for the call that sends them, and never logged;
 * `last_error` and every message here carry DeepTutor's reason with those cut out.
 */
function connected(deps: {
  db: Db;
  box: SecretBox;
  tokens: Tokens;
  config: DeepTutorConfig;
  publicOrigin: string;
  now: () => number;
}) {
  const { db, box, tokens, config, now } = deps;
  const client = createDeepTutorClient({ baseUrl: config.internalUrl });
  const lock = new KeyedLock();
  const opens = new RateLimiter(OPENS_PER_MINUTE, 60_000, now);
  /** Why a person without an account row yet could not get one; a row keeps its own `last_error`. */
  const failures = new Map<string, string>();
  /** The deletions `leaving` started, one after another. */
  let leavings: Promise<void> = Promise.resolve();

  // ------------------------------------------------------------ Verbatim's own sign-in

  let adminSession: Promise<string> | null = null;

  function signInAsAdmin(): Promise<string> {
    adminSession ??= client.login(config.adminUser, config.adminPassword).catch((error) => {
      adminSession = null;
      if (isRefusal(error, 401)) {
        throw unavailable(
          "DeepTutor 不接受 Verbatim 的管理员账号：VERBATIM_DEEPTUTOR_ADMIN_USER 或 VERBATIM_DEEPTUTOR_ADMIN_PASSWORD 不对",
        );
      }
      throw explain("Verbatim 登录 DeepTutor", error);
    });
    return adminSession;
  }

  /** A call as Verbatim's own DeepTutor admin. Its sign-in is kept in memory and renewed when refused. */
  async function admin<T>(call: (session: string) => Promise<T>): Promise<T> {
    const session = signInAsAdmin();
    try {
      return await call(await session);
    } catch (error) {
      if (isRefusal(error, 403) && error.detail === "Admin access required") {
        throw unavailable("Verbatim 在 DeepTutor 里用的账号不是管理员");
      }
      if (!isRefusal(error, 401)) throw error;
    }
    if (adminSession === session) adminSession = null;
    return call(await signInAsAdmin());
  }

  // ------------------------------------------------------------ the account row

  function save(account: Account, change: AccountChange): Account {
    const at = now();
    updateDeepTutorAccount(db, account.userId, change, at);
    return { ...account, ...change, updatedAt: new Date(at) };
  }

  const seal = (userId: string, password: string) =>
    box.seal(password, deeptutorPasswordContext(userId));

  /** Drops what Verbatim keeps about an account DeepTutor no longer has. */
  function forget(account: Account): void {
    if (account.mcpTokenId !== null) deleteTokenRow(db, account.userId, account.mcpTokenId);
    deleteDeepTutorAccount(db, account.userId);
  }

  function stateOf(userId: string): { account: DeepTutorAccountState; problem: string | null } {
    const row = findDeepTutorAccount(db, userId);
    const problem = row ? row.lastError : (failures.get(userId) ?? null);
    return { account: problem !== null ? "failed" : row?.readyAt ? "ready" : "none", problem };
  }

  /**
   * Runs an open or a repair and keeps its outcome: a failure's reason where `status` and the
   * admin page find it, and nothing once it works.
   */
  async function tracked<T>(userId: string, what: string, work: () => Promise<T>): Promise<T> {
    let result: T;
    try {
      result = await work();
    } catch (error) {
      if (error instanceof DomainError && error.code === "unavailable") {
        if (findDeepTutorAccount(db, userId)) {
          updateDeepTutorAccount(db, userId, { lastError: error.message }, now());
        } else {
          failures.set(userId, error.message);
        }
        console.warn(`deeptutor: ${what} failed for ${userId}: ${error.message}`);
      }
      throw error;
    }
    failures.delete(userId);
    if (findDeepTutorAccount(db, userId)?.lastError) {
      updateDeepTutorAccount(db, userId, { lastError: null }, now());
    }
    return result;
  }

  // ------------------------------------------------------------ making an account ready

  /**
   * A call about one account. When DeepTutor answers that it has no such account, and its list
   * of users agrees, that is `Gone`: `prepare` starts over with a new account.
   */
  async function onAccount<T>(
    account: Account,
    doing: string,
    call: (session: string) => Promise<T>,
  ): Promise<T> {
    try {
      return await admin(call);
    } catch (error) {
      if (isRefusal(error, 404)) {
        const users = await attempt("读取 DeepTutor 的用户列表", () =>
          admin((session) => client.listUsers(session)),
        );
        if (!users.some((user) => user.id === account.dtUserId)) throw new Gone();
      }
      throw explain(doing, error);
    }
  }

  /**
   * The name is taken: an account from before Verbatim kept them, or one a first attempt made and
   * could not record. Verbatim takes it over by giving it a new password, unless it is a
   * DeepTutor admin: those work in the owner's workspace and are never touched.
   */
  async function adopt(username: string, password: string): Promise<string> {
    const users = await attempt("读取 DeepTutor 的用户列表", () =>
      admin((session) => client.listUsers(session)),
    );
    const found = users.find((user) => user.username === username);
    if (!found) throw unavailable("DeepTutor 说这个用户名已经有人用了，用户列表里却找不到它");
    if (found.role === "admin") throw unavailable(FOREIGN_ADMIN);
    await attempt("重设 DeepTutor 账号的密码", () =>
      admin((session) => client.resetPassword(session, found.id, password)),
    );
    return found.id;
  }

  async function createAccount(user: UserRow): Promise<Account> {
    const username = user.email.toLowerCase();
    const password = newPassword();
    let dtUserId: string;
    try {
      dtUserId = await admin((session) => client.createUser(session, username, password));
    } catch (error) {
      if (!isRefusal(error, 409)) throw explain("在 DeepTutor 里建账号", error);
      dtUserId = await adopt(username, password);
    }
    const at = new Date(now());
    const account: Account = {
      userId: user.id,
      dtUserId,
      dtUsername: username,
      passwordCipher: seal(user.id, password),
      role: "user",
      mcpTokenId: null,
      readyAt: null,
      lastError: null,
      createdAt: at,
      updatedAt: at,
    };
    insertDeepTutorAccount(db, account);
    return account;
  }

  async function rotatePassword(current: Account): Promise<Account> {
    let account = current;
    if (account.role === "admin") {
      // DeepTutor resets an ordinary account's password only: step down first. The role step
      // that follows puts it back.
      await onAccount(account, "在 DeepTutor 里设置角色", (session) =>
        client.setRole(session, account.dtUsername, "user"),
      );
      account = save(account, { role: "user" });
    }
    const password = newPassword();
    await onAccount(account, "重设 DeepTutor 账号的密码", (session) =>
      client.resetPassword(session, account.dtUserId, password),
    );
    return save(account, { passwordCipher: seal(account.userId, password) });
  }

  async function changeRole(account: Account, role: DeepTutorRole): Promise<Account> {
    await onAccount(account, "在 DeepTutor 里设置角色", (session) =>
      client.setRole(session, account.dtUsername, role),
    );
    if (role === "user" || account.mcpTokenId === null) return save(account, { role });
    // An admin uses the owner's MCP server; the token wired into their own serves nothing now.
    deleteTokenRow(db, account.userId, account.mcpTokenId);
    return save(account, { role, mcpTokenId: null });
  }

  /**
   * Lends every model an admin may lend to an account that has none (`force`: whatever it has).
   * None to lend is not a failure: the person gets in, and the admin page says nobody can chat.
   */
  async function lend(account: Account, force: boolean): Promise<void> {
    const grant = await onAccount(account, "读取 DeepTutor 账号的授权", (session) =>
      client.grant(session, account.dtUserId),
    );
    if (!force && lendsModels(grant)) return;
    const models = await attempt("读取 DeepTutor 里可以借出的模型", () =>
      admin((session) => client.lendableModels(session)),
    );
    if (models.length === 0) return;
    await onAccount(account, "把模型借给 DeepTutor 账号", (session) =>
      client.saveGrant(session, account.dtUserId, { ...grant, models: { llm: models } }),
    );
  }

  /** Signs in as the person, with the password only Verbatim knows. */
  async function signIn(account: Account): Promise<string> {
    let password: string;
    try {
      password = box.open(account.passwordCipher, deeptutorPasswordContext(account.userId));
    } catch {
      // Sealed under another server secret (the key file was replaced): as lost as a wrong one.
      throw new StalePassword();
    }
    try {
      return await client.login(account.dtUsername, password);
    } catch (error) {
      if (isRefusal(error, 401)) throw new StalePassword();
      throw explain("用这个账号登录 DeepTutor", error);
    }
  }

  function issueToken(account: Account) {
    const request = { name: MCP_TOKEN_NAME, kind: "mcp" as const };
    try {
      return tokens.create(account.userId, request);
    } catch (error) {
      if (!(error instanceof DomainError && error.code === "limit_reached")) throw error;
    }
    // Full. The token being replaced counts too, so it goes first, if it is still there.
    if (account.mcpTokenId !== null && deleteTokenRow(db, account.userId, account.mcpTokenId)) {
      return tokens.create(account.userId, request);
    }
    throw unavailable(
      `这个账号的 MCP 令牌已经有 ${MAX_TOKENS_PER_KIND} 个了：先在 Verbatim 的「设置」里删掉一个不用的，再重试`,
    );
  }

  /**
   * A new Verbatim token for the person, tried and then saved as their own MCP server, signed in
   * as them: DeepTutor has no way to set up somebody else's. A failed attempt leaves no token.
   */
  async function wire(account: Account): Promise<Account> {
    const issued = issueToken(account);
    try {
      const session = await signIn(account);
      const target = { url: `${deps.publicOrigin}/mcp`, token: issued.token };
      const probe = await attempt("让 DeepTutor 连接 Verbatim", () =>
        client.testMcpServer(session, MCP_SERVER, target),
      );
      if (!probe.ok || probe.tools === 0) {
        throw unavailable(
          `DeepTutor 连不上这个账号的 Verbatim 视频库${probe.error ? `（${probe.error}）` : ""}`,
        );
      }
      try {
        await client.saveMcpServer(session, MCP_SERVER, target);
      } catch (error) {
        if (error instanceof DeepTutorError && error.code === "mcp.name_reserved") {
          throw unavailable(
            `DeepTutor 的公共 MCP 服务里已经有一个叫 ${MCP_SERVER} 的，个人的不能和它重名。请管理员在 DeepTutor 里给公共的那个改个名字`,
          );
        }
        throw explain("在 DeepTutor 里保存 MCP 服务", error);
      }
    } catch (error) {
      deleteTokenRow(db, account.userId, issued.info.id);
      throw error;
    }
    if (account.mcpTokenId !== null) deleteTokenRow(db, account.userId, account.mcpTokenId);
    return save(account, { mcpTokenId: issued.info.id });
  }

  async function steps(user: UserRow, mode: Mode): Promise<Account> {
    const role: DeepTutorRole = roleOf(user) === "admin" ? "admin" : "user";
    const kept = findDeepTutorAccount(db, user.id);
    let account = kept
      ? mode.rotate
        ? await rotatePassword(kept)
        : kept
      : await createAccount(user);
    if (account.role !== role) account = await changeRole(account, role);
    if (role === "user") {
      const first = account.readyAt === null;
      try {
        await lend(account, mode.renew);
      } catch (error) {
        // An account that already works stays open while DeepTutor's admin side has trouble.
        if (first || mode.renew || !(error instanceof DomainError)) throw error;
      }
      const wired =
        account.mcpTokenId !== null &&
        tokens.list(user.id).some((token) => token.id === account.mcpTokenId);
      if (!wired || mode.renew) account = await wire(account);
    }
    return account.readyAt === null ? save(account, { readyAt: new Date(now()) }) : account;
  }

  /** Every step that has not worked yet, in order. Idempotent. */
  async function prepare(user: UserRow, mode: Mode): Promise<Account> {
    try {
      return await steps(user, mode);
    } catch (error) {
      if (!(error instanceof Gone)) throw error;
    }
    // DeepTutor lost the account (deleted there, or its data went back to an older copy).
    const lost = findDeepTutorAccount(db, user.id);
    if (lost) forget(lost);
    try {
      return await steps(user, mode);
    } catch (error) {
      throw error instanceof Gone ? unavailable("DeepTutor 里的账号刚建好就不见了") : error;
    }
  }

  /** A ready account, signed in to: the person's own DeepTutor sign-in. */
  async function enter(user: UserRow, mode: Mode): Promise<string> {
    try {
      return await signIn(await prepare(user, mode));
    } catch (error) {
      if (!(error instanceof StalePassword)) throw error;
      // The password kept here stopped working (changed inside DeepTutor): set a new one, once.
      if (mode.rotate) throw unavailable("DeepTutor 不接受 Verbatim 刚给这个账号设的密码");
    }
    try {
      return await signIn(await prepare(user, { ...mode, rotate: true }));
    } catch (error) {
      throw error instanceof StalePassword
        ? unavailable("DeepTutor 不接受 Verbatim 刚给这个账号设的密码")
        : error;
    }
  }

  function signInUrl(handoff: string, next: string | undefined): string {
    // The browser is sent there: nowhere but the DeepTutor this server is connected to.
    if (!URL.canParse(handoff) || new URL(handoff).origin !== config.publicOrigin) {
      throw unavailable("DeepTutor 给的登录链接不在它自己的地址上");
    }
    const url = new URL(handoff);
    if (next !== undefined) url.searchParams.set("next", next);
    return url.toString();
  }

  /**
   * Deletes the account Verbatim kept for a person who is gone. Never an admin: those work in the
   * owner's workspace. DeepTutor does not check its sign-ins against its list of users, so a
   * browser still signed in stays so; the lent models are taken back first, which ends its use of
   * them. Best effort: whatever fails is left behind.
   */
  async function discard(account: Account): Promise<void> {
    try {
      const users = await admin((session) => client.listUsers(session));
      const found = users.find((user) => user.id === account.dtUserId);
      if (!found || found.username !== account.dtUsername || found.role === "admin") return;
      try {
        const grant = await admin((session) => client.grant(session, account.dtUserId));
        await admin((session) =>
          client.saveGrant(session, account.dtUserId, { ...grant, models: { llm: [] } }),
        );
      } catch (error) {
        if (!(error instanceof DeepTutorError || error instanceof DomainError)) throw error;
      }
      await admin((session) => client.deleteUser(session, account.dtUsername));
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown";
      console.warn(`deeptutor: the account kept for ${account.userId} was not deleted: ${reason}`);
    }
  }

  return {
    status(userId: string): DeepTutorStatus {
      return { enabled: true, url: config.publicOrigin, ...stateOf(userId) };
    },

    /**
     * Makes sure the person's account is ready and returns a link that signs their browser in to
     * it once, landing on `next` (a path inside DeepTutor) when given. One at a time per person.
     */
    async open(userId: string, next?: string): Promise<OpenDeepTutorResponse> {
      if (!opens.take(userId)) throw new DomainError("limit_reached", TOO_OFTEN);
      return lock.run(userId, () =>
        tracked(userId, "open", async () => {
          const user = findUserRow(db, userId);
          if (!user) throw new DomainError("unauthorized", "请先登录");
          const session = await enter(user, { rotate: false, renew: false });
          let handoff: string;
          try {
            handoff = await client.handoff(session, config.publicOrigin);
          } catch (error) {
            if (isRefusal(error, 429)) throw new DomainError("limit_reached", TOO_OFTEN);
            throw explain("向 DeepTutor 要登录链接", error);
          }
          return { url: signInUrl(handoff, next) };
        }),
      );
    },

    /** What the admin page shows. `reachable` is checked by signing in afresh, right now. */
    async adminStatus(): Promise<AdminDeepTutor> {
      const known = {
        enabled: true,
        url: config.publicOrigin,
        accounts: countReadyDeepTutorAccounts(db),
      };
      adminSession = null;
      try {
        const models = await admin((session) => client.lendableModels(session));
        const lendableModels = models.reduce((n, profile) => n + profile.model_ids.length, 0);
        return { ...known, reachable: true, problem: null, lendableModels };
      } catch (error) {
        const problem = explain("读取 DeepTutor 里可以借出的模型", error).message;
        return { ...known, reachable: false, problem, lendableModels: 0 };
      }
    },

    /**
     * Sets a person's account up again from the start: a new password, the models, a new token
     * and the MCP server; then signs in once to see that it works. `not_found` for nobody.
     */
    async repair(userId: string): Promise<void> {
      const user = findUserRow(db, userId);
      if (!user) throw new DomainError("not_found", "账号不存在");
      await lock.run(userId, () =>
        tracked(userId, "repair", () => enter(user, { rotate: true, renew: true })),
      );
    },

    accountState(userId: string): DeepTutorAccountState {
      return stateOf(userId).account;
    },

    /**
     * For an account about to be deleted. Call it before (its row here goes with the Verbatim
     * account), and call what it returns once the account is gone: that deletes the DeepTutor
     * account in the background and never fails the deletion it follows.
     */
    leaving(userId: string): () => void {
      const account = findDeepTutorAccount(db, userId);
      return () => {
        failures.delete(userId);
        if (account) leavings = leavings.then(() => lock.run(userId, () => discard(account)));
      };
    },

    /** Resolves once the deletions started so far are done (tests wait on it). */
    settled: (): Promise<void> => leavings,
  };
}

export type DeepTutor = ReturnType<typeof connected>;

export function createDeepTutor(deps: {
  db: Db;
  box: SecretBox;
  tokens: Tokens;
  /** Null: this server is connected to no DeepTutor, and every method says so. */
  config: DeepTutorConfig | null;
  /** Verbatim's own public origin; each person's DeepTutor is pointed at `<origin>/mcp`. */
  publicOrigin: string;
  now?: () => number;
}): DeepTutor {
  const { config } = deps;
  return config ? connected({ ...deps, config, now: deps.now ?? Date.now }) : disconnected();
}
