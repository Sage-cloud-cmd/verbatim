import { createHash, randomBytes } from "node:crypto";
import type { TokenInfo, TokenKind } from "@verbatim/contract";
import { DomainError, type TokenAuth } from "@verbatim/core";
import {
  countTokens,
  type Db,
  deleteTokenRow,
  insertToken,
  listTokenRows,
  newId,
  type TokenRow,
  tokenOwner,
  touchToken,
} from "@verbatim/db";

export const MAX_TOKENS_PER_KIND = 5;
const PREFIX: Record<TokenKind, string> = { mcp: "vb_mcp_", extension: "vb_ext_" };

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function toInfo(row: TokenRow): TokenInfo {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    start: row.start,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

/** Bearer tokens for MCP clients and the extension. Only a SHA-256 of each token is stored. */
export function createTokens(db: Db, now: () => number = Date.now) {
  const auth: TokenAuth = {
    async userForToken(kind, token) {
      if (!token.startsWith(PREFIX[kind]) || token.length > 200) return null;
      const owner = tokenOwner(db, kind, hashToken(token));
      if (!owner) return null;
      const at = now();
      if (!owner.lastUsedAt || at - owner.lastUsedAt.getTime() >= 60_000)
        touchToken(db, owner.id, at);
      return owner.userId;
    },
  };

  return {
    auth,

    list(userId: string): TokenInfo[] {
      return listTokenRows(db, userId).map(toInfo);
    },

    create(userId: string, request: { name: string; kind: TokenKind }) {
      const token = `${PREFIX[request.kind]}${randomBytes(32).toString("base64url")}`;
      const row: TokenRow = {
        id: newId(),
        userId,
        kind: request.kind,
        name: request.name,
        tokenHash: hashToken(token),
        start: token.slice(0, PREFIX[request.kind].length + 5),
        createdAt: new Date(now()),
        lastUsedAt: null,
      };
      db.transaction(
        (tx) => {
          if (countTokens(tx, userId, request.kind) >= MAX_TOKENS_PER_KIND) {
            throw new DomainError("limit_reached", `每类令牌最多 ${MAX_TOKENS_PER_KIND} 个`);
          }
          insertToken(tx, row);
        },
        { behavior: "immediate" },
      );
      return { token, info: toInfo(row) };
    },

    remove(userId: string, id: string): void {
      if (!deleteTokenRow(db, userId, id)) throw new DomainError("not_found", "令牌不存在");
    },
  };
}

export type Tokens = ReturnType<typeof createTokens>;
