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

/** 登录后默认的去处：工作台就在站点根路径。 */
export const DEFAULT_NEXT = "/";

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

/* ── 落点：消毒过了，还要看得动 ────────────────────────────────────── */

/**
 * 只有站长打得开的页面。
 *
 * 服务端那道门（web/application.py 的中间件）拦的是两条：正式地址与它的兼容
 * 跳转前缀。这里**只列正式地址**，理由有两条，缺一条都不足以省掉另一条：
 *   1. 兼容前缀永远不会出现在 `next=` 里——中间件写这个参数时先过
 *      `_canonical_next(path)`，前缀在那一步就被摘掉了；
 *   2. 前端源码里一条兼容前缀的字面量都不许留（tests/test_next_shell_routes.py
 *      整棵 frontend/src 扫），留一条就会有人顺手拿它去拼链接，白多一跳。
 * 手打一条带兼容前缀的地址仍然会被服务端那道门拦下，行为与改这条之前一致。
 */
const ADMIN_ONLY_PATHS = new Set(["/admin"]);

/** `next` 指向的是不是一条站长专属路径。查询串与 hash 不参与判断——中间件比的是 path。 */
export function isAdminOnlyPath(next: string): boolean {
  const path = next.split("?")[0]?.split("#")[0] ?? "";
  // `/admin/` 与 `/admin` 是同一处；去掉尾斜杠再比，别让一个斜杠绕过判断。
  const normalized = path.replace(/\/+$/, "") || "/";
  return ADMIN_ONLY_PATHS.has(normalized);
}

/**
 * 登录成功之后真正要去的地方。
 *
 * 为什么不直接跳 `next`：`?next=/admin` 是任何人都能构造的（后台的链接被转发、
 * 会话过期时中间件自己也会写这个参数）。会员登录成功后跳过去，会被中间件 302
 * 回工作台——用户看见的是「进后台失败了一下」，而这一跳完全可以在前端省掉：
 * 登录响应里已经带着 `role`（服务端返回的就是 `/api/me` 的同一份 `_public_user`）。
 *
 * 角色未知（null / 直接落在改密模式）时**不降级**：这时前端没有比服务端更多的
 * 信息，照旧把落点交给中间件裁决，行为与改这条之前一致。
 */
export function loginLanding(next: string, role: string | null | undefined): string {
  if (role && role !== "admin" && isAdminOnlyPath(next)) return DEFAULT_NEXT;
  return next;
}

/**
 * 从查询串解析出这一次要渲染成什么样。
 *
 * 优先级：带邀请码 > `?mode=` > 登录。邀请码优先是产品决策——邀请链接
 * 形如 `/login?invite=<码>`，点进来的人还没有账号，落在登录页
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

/* ── 401：给一条出路 ─────────────────────────────────────────────────── */

/**
 * 服务端对「密码错 / 待审核 / 已拒绝 / 已停用」故意回同一句话（不泄露账号是否
 * 存在、处于什么状态），这条边界不动。但只回那一句，后三种人会一直重打密码：
 * 他们的密码**是对的**，页面却在暗示密码错了。
 *
 * 所以在那句裁决下面再补一句**不泄露任何状态**的引导：它对四种情况都成立，
 * 说的是「接下来能做什么」，而不是「你属于哪一种」。
 */
export const ACCOUNT_HELP_TEXT = "确认密码无误的话，账号可能仍在审核或已被停用，请联系站长。";

/**
 * 这一次的错误要不要跟一句引导。
 *
 * 只在登录模式的 401 上给：注册的 400（邮箱已占用之类）自己就说清楚了，
 * 429 有自己的文案，改密的 400 是「当前密码不对」——都不该跟这句。
 */
export function loginErrorHint(mode: AuthMode, status: number | null): string | null {
  return mode === "login" && status === 401 ? ACCOUNT_HELP_TEXT : null;
}

/* ── 限流：连续 429 的升级 ───────────────────────────────────────────── */

/**
 * 第一次 429 之后按钮禁用多久。
 *
 * 服务端的窗口是 **8 次 / 300 秒 / IP**（web/application.py 的 `_limited`），
 * 10 秒只是「别再接着捶」的一个停顿，不是「10 秒之后就能登进去」。
 */
export const RATE_LIMIT_COOLDOWN_MS = 10_000;

/**
 * 第二次起的冷却。
 *
 * 为什么要升级：第一次那 10 秒倒数完，用户会立刻再点一次，然后拿到**同一句**
 * 「稍后重试」和**同一个** 10 秒倒数——界面等于在反复承诺一个它兑现不了的时刻。
 * 从第二次开始把停顿拉到 60 秒，并且把文案换成不带秒数的那一句（见下）：
 * 按钮上的倒数只承诺「这颗按钮什么时候能再按」，真正要等多久由文案说。
 */
export const RATE_LIMIT_REPEAT_COOLDOWN_MS = 60_000;

/** 冷却上限。服务端将来若给出 Retry-After，也不允许把按钮锁到看起来像坏了。 */
export const RATE_LIMIT_MAX_COOLDOWN_MS = 15 * 60_000;

/**
 * 第二次起的文案。**不承诺秒数**——服务端的窗口是 300 秒，说「10 秒」是假的。
 *
 * 第一次仍然原样透传服务端那句（"尝试过于频繁，请稍后重试"）：一次意外触发
 * 不值得用更重的措辞吓人，而且那句话的措辞权在后端。
 */
export const RATE_LIMIT_REPEAT_TEXT = "登录尝试过于频繁，请几分钟后再试";

export interface RateLimitState {
  /** 连续拿到 429 的次数。任何一次别的结局（成功 / 401 / 网络错）都清零。 */
  strikes: number;
  /** 冷却截止的时间戳；0 表示不在冷却。 */
  until: number;
}

export const IDLE_RATE_LIMIT: RateLimitState = { strikes: 0, until: 0 };

export type RateLimitEvent =
  /** 拿到一个 429。`retryAfterMs` 是服务端 `Retry-After` 说的等待时长，没有则为 null。 */
  | { type: "limited"; now: number; retryAfterMs?: number | null | undefined }
  /** 任何非 429 的结局。 */
  | { type: "settled" };

/** 纯状态转移。永远返回新对象（除非什么都没变），不改 `current`。 */
export function reduceRateLimit(
  current: RateLimitState,
  event: RateLimitEvent,
): RateLimitState {
  if (event.type === "settled") {
    return current.strikes === 0 && current.until === 0 ? current : IDLE_RATE_LIMIT;
  }
  const strikes = current.strikes + 1;
  const server =
    typeof event.retryAfterMs === "number" && Number.isFinite(event.retryAfterMs)
      ? event.retryAfterMs
      : 0;
  const cooldown =
    server > 0
      ? Math.min(server, RATE_LIMIT_MAX_COOLDOWN_MS)
      : strikes >= 2
        ? RATE_LIMIT_REPEAT_COOLDOWN_MS
        : RATE_LIMIT_COOLDOWN_MS;
  return { strikes, until: event.now + cooldown };
}

/**
 * 错误行要显示的那句话。
 *
 * 第一次用服务端原话，第二次起换成不带秒数的那句——措辞权在这里从后端接过来
 * 是有意的：后端并不知道这是**连续第几次**。
 */
export function rateLimitText(state: RateLimitState, serverText: string): string {
  return state.strikes >= 2 ? RATE_LIMIT_REPEAT_TEXT : serverText;
}

/** 按钮上还要倒数几秒。0 表示可以再点了。 */
export function cooldownSecondsLeft(state: RateLimitState, now: number): number {
  return state.until > now ? Math.ceil((state.until - now) / 1000) : 0;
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
