/**
 * 「连接 AI 工具」弹窗的纯逻辑：MCP 地址、各客户端的接入写法、时间文案。
 *
 * 令牌明文只会作为参数经过这里，拼进用户主动复制的接入命令；这里不存它，
 * 也不把它放进任何提示文案。没有明文时一律用占位符。
 */

export const MCP_PATH = "/mcp";
export const TOKEN_PLACEHOLDER = "<你的令牌>";
export const DEFAULT_TOKEN_NAME = "DeepTutor";
export const TOKEN_NAME_MAX = 40;
export const TOKEN_ONCE_WARNING = "只显示这一次，关闭弹窗后无法再次查看。令牌等同密码，请勿外发。";

export function mcpEndpoint(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${MCP_PATH}`;
}

/** 请求头 `Authorization` 的值（DeepTutor 这类按「名称 / 值」分栏填写的客户端用）。 */
export function bearerValue(secret?: string | null): string {
  return `Bearer ${secret || TOKEN_PLACEHOLDER}`;
}

/** 整行写法：`Authorization: Bearer …`，给只收一整行请求头的客户端用。 */
export function authorizationHeader(secret?: string | null): string {
  return `Authorization: ${bearerValue(secret)}`;
}

/** Claude Code 的一行接入命令（`claude mcp add --transport http`）。 */
export function claudeCodeCommand(endpoint: string, secret?: string | null): string {
  return `claude mcp add --transport http vt ${endpoint} --header "${authorizationHeader(secret)}"`;
}

const TIME_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function tokenTimeText(iso: string | null | undefined, empty = "从未使用"): string {
  if (!iso) return empty;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "时间未知" : TIME_FORMAT.format(date);
}

export function canCreateToken(count: number, limit: number, name: string): boolean {
  const trimmed = name.trim();
  return count < limit && trimmed.length > 0 && trimmed.length <= TOKEN_NAME_MAX;
}
