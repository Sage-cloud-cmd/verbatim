import { expect, test } from "bun:test";
import type { TokenInfo } from "@verbatim/contract";
import { type ApiClient, ApiError } from "../../../api/client";
import { createExtensionToken, extensionTokenName, tokenToReplace } from "./-pairing";

const day = (n: number) => `2026-10-${String(n).padStart(2, "0")}T08:00:00.000Z`;
const token = (
  id: string,
  createdOn: number,
  usedOn: number | null,
  kind: TokenInfo["kind"] = "extension",
): TokenInfo => ({
  id,
  name: id,
  kind,
  start: "vbt_abcd",
  createdAt: day(createdOn),
  lastUsedAt: usedOn === null ? null : day(usedOn),
});

test("a token made here is named after the browser, the system and the day", () => {
  const today = new Date(2026, 9, 10);
  expect(extensionTokenName({ name: "Chrome", os: "mac" }, today)).toBe("Chrome · macOS · 10/10");
  expect(extensionTokenName({ name: "Edge", os: "windows" }, today)).toBe("Edge · Windows · 10/10");
  // Linux and the like, and a Chromium browser that does not say whose it is.
  expect(extensionTokenName({ name: "这个浏览器", os: "other" }, today)).toBe("浏览器 · 10/10");
});

test("the token given up is the one used longest ago, a never-used one first, an MCP token never", () => {
  const used = [token("recent", 1, 9), token("stale", 2, 3), token("middle", 3, 5)];
  expect(tokenToReplace(used)?.id).toBe("stale");
  // Never used: left behind by a connect that was repeated at once. The oldest of those goes.
  const unused = [token("new-unused", 8, null), ...used, token("old-unused", 4, null)];
  expect(tokenToReplace(unused)?.id).toBe("old-unused");
  expect(tokenToReplace([token("deeptutor", 1, null, "mcp"), ...used])?.id).toBe("stale");
  expect(tokenToReplace([token("deeptutor", 1, 2, "mcp")])).toBeNull();
});

/** The tokens API over a list: five extension tokens at most, every request noted. */
function account(tokens: TokenInfo[], { limit = 5 } = {}) {
  const requests: string[] = [];
  const call = (async (
    name: string,
    args?: { params?: { id: string }; body?: { name: string } },
  ) => {
    if (name === "listTokens") {
      requests.push("list");
      return { tokens };
    }
    if (name === "deleteToken") {
      requests.push(`delete ${args?.params?.id}`);
      tokens.splice(
        tokens.findIndex((t) => t.id === args?.params?.id),
        1,
      );
      return undefined;
    }
    if (name !== "createToken") throw new ApiError("internal", "unexpected", 500);
    requests.push("create");
    if (tokens.filter((t) => t.kind === "extension").length >= limit)
      throw new ApiError("limit_reached", "每类令牌最多 5 个", 429, true);
    const info = token(args?.body?.name ?? "", 10, null);
    tokens.push(info);
    return { token: "vbt_secret", info };
  }) as unknown as ApiClient;
  return { call, requests, ids: () => tokens.map((t) => t.id) };
}

test("with room, connecting only creates a token", async () => {
  const mine = account([token("a", 1, 2)]);
  const { created, replaced } = await createExtensionToken(mine.call, "Chrome · macOS · 10/10");
  expect([created.info.name, replaced]).toEqual(["Chrome · macOS · 10/10", null]);
  expect(mine.requests).toEqual(["create"]);
});

test("at the limit, the token used longest ago makes room and the new one is created", async () => {
  const mine = account([
    token("a", 1, 9),
    token("b", 2, 4),
    token("c", 3, 8),
    token("d", 4, 7),
    token("e", 5, 6),
    token("deeptutor", 1, 2, "mcp"),
  ]);
  const { created, replaced } = await createExtensionToken(mine.call, "new");
  expect([created.info.name, replaced?.id]).toEqual(["new", "b"]);
  expect(mine.requests).toEqual(["create", "list", "delete b", "create"]);
  expect(mine.ids()).toEqual(["a", "c", "d", "e", "deeptutor", "new"]);
});

test("room is made once: still refused, or failing for another reason, nothing more is deleted", async () => {
  // A limit the page cannot get under (the list it sees has nothing left to give up).
  const stuck = account([token("a", 1, 2)], { limit: 0 });
  await expect(createExtensionToken(stuck.call, "new")).rejects.toMatchObject({
    code: "limit_reached",
  });
  expect(stuck.requests).toEqual(["create", "list", "delete a", "create"]);

  const signedOut = account([token("a", 1, 2)]);
  const call = (async (name: string) => {
    signedOut.requests.push(name);
    throw new ApiError("unauthorized", "未登录", 401, true);
  }) as unknown as ApiClient;
  await expect(createExtensionToken(call, "new")).rejects.toMatchObject({ code: "unauthorized" });
  expect(signedOut.requests).toEqual(["createToken"]);
});
