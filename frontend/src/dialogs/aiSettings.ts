/**
 * AI 设置的纯逻辑：输入清洗、校验、状态行文案。
 *
 * 这两个清洗函数是从老 `static/ai-settings.js`（已删除）逐条搬过来的，**行为必须一致**：
 * 同一个用户在旧页面填过一次、在新弹窗再填一次，两边算出来的 base_url 必须
 * 是同一个字符串，否则「明明没改地址，保存后请求却发去了别处」。
 *
 * 三种真实的粘贴事故，清洗就是为它们存在的：
 *   · 从文档里连「Bearer 」一起复制（`Authorization: Bearer sk-…`）
 *   · 把**完整的**请求地址粘进「接口地址」（`https://x/v1/chat/completions`）
 *   · 只写域名（`api.deepseek.com`）——各家客户端的习惯是自动补 `/v1`
 * 清洗之后把结果**写回输入框**，所见即所存；再配一行「实际请求：…」，
 * 路径坑当场现形。
 */

/** 去掉 `Bearer ` 前缀与**全部**空白。密钥里不可能有空格，粘贴时却常常带进来。 */
export function cleanKey(raw: string): string {
  return (raw || "")
    .trim()
    .replace(/^bearer\s+/i, "")
    .replace(/\s+/g, "");
}

/**
 * 规整接口地址。
 *
 * 顺序不能改：先补协议 → 再剥尾斜杠与误粘的 `/chat/completions` → 最后给
 * 裸域名补 `/v1`。反过来会把 `https://x/chat/completions` 变成
 * `https://x/chat/completions/v1`。
 */
export function normalizeBase(raw: string): string {
  let value = (raw || "").trim();
  if (!value) return "";
  // 裸域名（含点、后面要么结束要么跟 / 或 :）才补协议；乱敲的字符串留给校验拦。
  if (!/^https?:\/\//i.test(value) && /^[\w.-]+\.[a-z]{2,}([/:]|$)/i.test(value)) {
    value = `https://${value}`;
  }
  value = value
    .replace(/\/+$/, "")
    .replace(/\/chat\/completions$/i, "")
    .replace(/\/+$/, "");
  try {
    const parsed = new URL(value);
    // 只有**根路径**才补 /v1（与 Cherry Studio 等客户端同习惯）；写了路径的尊重原样。
    if (!parsed.pathname || parsed.pathname === "/") value += "/v1";
  } catch {
    /* 非法地址交给 validateBase 拦，这里不猜 */
  }
  return value;
}

/** 输入框下面那一行「实际请求：…」。空地址不显示，避免凭空出现一条假路径。 */
export function requestPreview(rawBase: string): string {
  const base = normalizeBase(rawBase);
  return base ? `实际请求：${base}/chat/completions` : "";
}

/** 校验文案沿用老弹窗，一字不改。 */
export const EMPTY_KEY_MESSAGE = "Key 为空。如需删除已保存的配置请点「清除」";
export const BAD_BASE_MESSAGE = "接口地址要以 http:// 或 https:// 开头";

export interface AIDraft {
  base: string;
  model: string;
  key: string;
}

/**
 * 保存前校验。
 *
 * `hasStoredKey` 是新弹窗与老弹窗唯一的行为差异：密钥只写不回显，所以
 * 「输入框是空的」不再等于「没有密钥」。已经存过就允许留空（= 不改），
 * 一把都没有才报「Key 为空」。
 */
export function validateDraft(draft: AIDraft, hasStoredKey: boolean): string | null {
  if (!cleanKey(draft.key) && !hasStoredKey) return EMPTY_KEY_MESSAGE;
  const base = normalizeBase(draft.base);
  if (base && !/^https?:\/\//i.test(base)) return BAD_BASE_MESSAGE;
  return null;
}

/** 「测试连接」不要求先有密钥：没有个人配置时它测的是站长共享 AI。 */
export function validateForTest(draft: AIDraft): string | null {
  const base = normalizeBase(draft.base);
  if (base && !/^https?:\/\//i.test(base)) return BAD_BASE_MESSAGE;
  return null;
}

/** 未保存修改的指纹。清洗后再比，避免「多打一个空格」被当成修改。 */
export function draftFingerprint(draft: AIDraft): string {
  return JSON.stringify([normalizeBase(draft.base), draft.model.trim(), cleanKey(draft.key)]);
}

export interface SharedAISnapshot {
  enabled: boolean;
  model: string;
}

/**
 * 状态行：没有个人配置时，把「现在到底在用谁的额度」说出来。
 *
 * 老弹窗把账号邮箱也拼进这一句，新弹窗不拼：邮箱就在头像菜单第一行，
 * 而这一句要回答的是「我不填 key 会怎样」。
 */
export function personalStatusLine(
  meta: { has_key: boolean; model: string; base_url: string },
  shared: SharedAISnapshot | null,
): string {
  if (meta.has_key) {
    return `正在使用个人 AI（${meta.model || "默认模型"} @ ${meta.base_url || "默认地址"}）。`;
  }
  if (shared?.enabled) {
    return shared.model
      ? `没有个人配置，正在自动使用站长共享 AI（${shared.model}）。`
      : "没有个人配置，正在自动使用站长共享 AI。";
  }
  return "站长尚未提供共享 AI，如需使用 AI 功能请填写个人 Key。";
}

/**
 * 长文自检那一句。
 *
 * 「连得上」不等于「能用」：AI 笔记走的是长文流式输出，而中转站最常见的坏法恰恰是
 * **短请求正常、长输出中途断**。服务端因此在测试结果里单独带回这一项，
 * 界面必须把它说出来，否则用户拿着一个绿灯，却每条视频的笔记都失败。
 * 旧版服务端不返回这几个字段时返回空串——不假装测过。
 */
export function streamCheckLine(result: {
  stream_ok?: boolean;
  stream_chars?: number;
  stream_detail?: string;
}): string {
  if (result.stream_ok === undefined) return "";
  if (result.stream_ok) {
    return `长文生成正常（一次连续输出 ${result.stream_chars ?? 0} 字符），可以用来生成 AI 笔记。`;
  }
  const reason = result.stream_detail || "上游中途断流";
  return `长文生成不可用：${reason}。短请求是通的，但 AI 笔记这类长输出会被截断——换一个模型或接口再试。`;
}

/** 测试成功那一行。延迟按秒给一位小数，与老弹窗一致。 */
export function testSuccessLine(result: {
  model: string;
  latency_ms: number;
  shared: boolean;
  stream_ok?: boolean;
  stream_chars?: number;
  stream_detail?: string;
}): string {
  const seconds = (result.latency_ms / 1000).toFixed(1);
  const head = result.shared
    ? `共享 AI 连接正常：${result.model}（${seconds} 秒）。不填个人 Key 也能直接使用 AI 功能。`
    : `连接正常：${result.model}（${seconds} 秒）。可以放心保存。`;
  const stream = streamCheckLine(result);
  return stream ? `${head}\n${stream}` : head;
}
