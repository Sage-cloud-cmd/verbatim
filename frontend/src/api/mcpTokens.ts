/**
 * MCP 令牌（`/api/me/mcp-tokens`）：让 AI 工具（DeepTutor、Claude 等）通过 `/mcp`
 * 读取这个账号的转录、提交链接。
 *
 * 这枚令牌**等同密码**，而且比扩展用的导入令牌权限更大（能读全部转录）。所以：
 *   · 明文只在 POST 的响应里出现一次，服务端不会再返回第二次；
 *   · 列表只有名称、前缀和时间，没有明文也没有哈希；
 *   · 明文的去向只有弹窗里那个揭示框和用户主动点的复制按钮——不进 toast、
 *     错误文案、console、URL 或任何浏览器存储。
 */
import { api } from "./client";

export interface McpToken {
  id: string;
  name: string;
  /** 明文的前 12 个字符（`vtm_` + 8 位），只用来认出是哪一枚。 */
  prefix: string;
  created_at: string;
  last_used_at: string | null;
}

export interface McpTokenList {
  tokens: McpToken[];
  limit: number;
}

export interface McpTokenCreated {
  token: string;
  item: McpToken;
}

export function fetchMcpTokens(signal?: AbortSignal): Promise<McpTokenList> {
  return api<McpTokenList>("/api/me/mcp-tokens", {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}

export function createMcpToken(name: string): Promise<McpTokenCreated> {
  return api<McpTokenCreated>("/api/me/mcp-tokens", { method: "POST", body: { name } });
}

export function revokeMcpToken(id: string): Promise<void> {
  return api<void>(`/api/me/mcp-tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
}
