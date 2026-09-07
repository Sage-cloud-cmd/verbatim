/**
 * 登录页的纯逻辑：URL 参数怎么读、跳哪儿去、邀请码预览是什么状态。
 *
 * 为什么单独成模块：这三件事全是「改错了不会报错，只会悄悄跑偏」的类型。
 *   1. `next` 的消毒规则一旦松掉，`?next=//evil.com` 就变成一个开放重定向——
 *      登录页是匿名可达的，这条参数完全由攻击者控制；
 *   2. 模式判定（登录 / 注册 / 改密）散在组件里，就会出现「带邀请码进来却
 *      停在登录页」这类只有手点才能发现的漏判；
 *   3. 邀请码预览有一个**必须区分**的第四态：网络失败。老登录页把它当成
 *      「有效」处理，理由是对的（别把有效邀请说成失效），但那句注释是
 *      整段逻辑里唯一的说明。这里把它升成一个有名字的状态 `unknown`，
 *      并且规定它**什么都不说**——裁决权交给提交时的服务端。
 *
 * 全部是纯函数，不碰 DOM、不碰网络，node --test 直接加载
 * （见 frontend/tests/auth-state.test.ts）。
 */

export type AuthMode = "login" | "register" | "change";

/** 登录后默认的去处。新壳的工作台在 /next，不是老页面的 /。 */
export const DEFAULT_NEXT = "/next";

/**
 * 把 `?next=` 消毒成一个**同源相对路径**。
 *
 * 判据与老登录页的 `/^\/(?![\/\\])/` 同源，但补了老实现漏掉的一类：
 * 浏览器在导航前会把 URL 里的 Tab / 换行 / 回车直接删掉，于是
 * `"/{TAB}/evil.com"` 落到 `location.assign` 时会变成 `"//evil.com"` ——
 * 一条协议相对地址，浏览器补上当前协议就跳去了 evil.com。老正则只看
 * 第一个字符，这一串是以 `/` 开头的，能过。所以这里先把带控制字符与
 * 空白的输入整个否掉，再判断前缀。
 *
 * 拒绝时一律回落到 DEFAULT_NEXT，不抛错：这是一条用户可见的导航，
 * 报错只会把人困在登录页。
 */
export function sanitizeNext(raw: string | null | undefined): string {
  if (typeof raw !== "string" || raw === "") return DEFAULT_NEXT;
  // 控制字符 + 空白：浏览器会在导航前剔掉它们，剔完可能变成另一个地址。
  if (/[\u0000-\u0020\u007f]/.test(raw)) return DEFAULT_NEXT;
  // 反斜杠：会被规范化成 `/`，`/\evil.com` 同样是一条协议相对地址。
  if (raw.includes("\\")) return DEFAULT_NEXT;
  if (!raw.startsWith("/")) return DEFAULT_NEXT;
  // `//host` 是协议相对地址，不是本站路径。
  if (raw.startsWith("//")) return DEFAULT_NEXT;
  return raw;
}

export interface AuthQuery {
  mode: AuthMode;
  /** 已消毒，可以直接交给 location.assign。 */
  next: string;
  /** 已去空白；空串表示没带邀请码。 */
  invite: string;
}

/**
 * 从查询串解析出这一次要渲染成什么样。
 *
 * 优先级：带邀请码 > `?mode=` > 登录。邀请码优先是产品决策——邀请链接
 * 形如 `/next/login?invite=<码>`，点进来的人还没有账号，落在登录页
 * 只会让他先失败一次。
 */
export function readAuthQuery(search: string): AuthQuery {
  const params = new URLSearchParams(search);
  const invite = (params.get("invite") ?? "").trim();
  const requested = params.get("mode");
  const mode: AuthMode = invite
    ? "register"
    : requested === "change" || requested === "register"
      ? requested
      : "login";
  return { mode, next: sanitizeNext(params.get("next")), invite };
}

/* ── 邀请码预览 ──────────────────────────────────────────────────────── */

/**
 * none     没填码，不显示预览
 * checking 正在问服务端（不显示预览，避免 400ms 防抖之后再闪一下）
 * valid    服务端说有效
 * invalid  服务端说无效
 * unknown  没问到（网络失败）——**什么都不说**，由提交时的服务端裁决
 */
export type InvitePreviewState = "none" | "checking" | "valid" | "invalid" | "unknown";

export interface InvitePreview {
  state: InvitePreviewState;
  /** 只有 valid 时才可能非空。 */
  label: string;
}

export const IDLE_INVITE_PREVIEW: InvitePreview = { state: "none", label: "" };

export type InvitePreviewEvent =
  | { type: "code"; code: string }
  | { type: "resolved"; valid: boolean; label?: string | undefined }
  | { type: "failed" };

/** 纯状态转移。永远返回新对象，不改 `current`。 */
export function reduceInvitePreview(
  current: InvitePreview,
  event: InvitePreviewEvent,
): InvitePreview {
  switch (event.type) {
    case "code":
      return event.code.trim() === ""
        ? { state: "none", label: "" }
        : { state: "checking", label: "" };
    case "resolved":
      return event.valid
        ? { state: "valid", label: (event.label ?? "").trim() }
        : { state: "invalid", label: "" };
    case "failed":
      // 网络抖动不许把有效邀请说成失效：这正是老登录页那句注释守住的东西。
      return { state: "unknown", label: "" };
    default:
      return current;
  }
}

export const INVITE_INVALID_TEXT = "邀请码无效或已失效";

/** 预览行要显示的文字；`null` 表示这一态**不说话**。 */
export function invitePreviewText(preview: InvitePreview): string | null {
  if (preview.state === "valid") {
    return preview.label ? `邀请码有效 · ${preview.label}` : "邀请码有效";
  }
  if (preview.state === "invalid") return INVITE_INVALID_TEXT;
  return null;
}

/**
 * 预览**永远不阻塞提交**：服务端才是唯一裁决者。
 *
 * 写成一个函数而不是散在组件里的一句注释，是为了让契约测试能钉住它：
 * 「预览说无效就把按钮禁掉」看起来很贴心，实际会让网络抖动
 * （state=unknown）或限流（/api/invite 是 10 次 /300 秒）直接堵死注册。
 */
export function inviteBlocksSubmit(): false {
  return false;
}

/* ── 改密：两次输入 ──────────────────────────────────────────────────── */

export const PASSWORD_MISMATCH_TEXT = "两次输入的新密码不一致";

/**
 * 只管「两次输入是否一致」。长度（10–200）由 input 的 minlength/maxlength +
 * `form.reportValidity()` 承担，不在这里重写一份——两份规则必然漂移。
 */
export function changePasswordIssue(next: string, confirm: string): string | null {
  return next === confirm ? null : PASSWORD_MISMATCH_TEXT;
}
