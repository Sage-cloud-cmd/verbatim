/**
 * /login —— 登录 / 注册申请 / 强制改密，三件事一张卡。
 *
 * 版面：奶油页底上居中的一张 2px 墨线 + 6px 硬投影的卡，最宽 440px。
 * 这一页没有顶栏、没有侧栏、没有可导航的第二处——它只有一个动作，
 * 所以整页的视觉重量都压在这张卡上，不再像老登录页那样左边放一屏营销文案。
 *
 * 三条与老登录页**行为一致**、不可回退的东西：
 *   1. `?next=` 只接受同源相对路径（消毒在 authState.ts，见那里的注释）；
 *   2. 登录成功但 `must_change_password` 时**不跳转**，就地切到改密模式；
 *   3. 邀请码预览只是提示，永不阻塞提交——服务端才是裁决者。
 *
 * 两条与老登录页不同的地方（有意为之）：
 *   1. 提交走 useAsyncAction，连点 5 次只发 1 个请求（老页面靠 `submit.disabled`，
 *      同一帧内连发仍会漏过去）；
 *   2. 429 之后按钮会真的禁用并倒数——老页面只把错误文字打出来，
 *      用户会继续点，把限流窗口一直续上。
 *
 * 版面上有一条**不能回退**的约束：报错行在提交按钮**下面**。
 * 它原来在按钮上方，出现时把按钮整个往下推了 32px（1280 宽实测；文案换行更多）——
 * 手指/鼠标停在原处再点一次，点到的是那条刚长出来的错误条。反馈必须出现在
 * 不会移动下一步动作的地方，所以它排在按钮之后（`role="alert"` 保证读屏照样播报）。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../api/client";
import { changePassword, login, previewInvite, register } from "../api/auth";
import { logout as endSession } from "../api/session";
import { BrandMark } from "../brand/BrandMark";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { EyeIcon, EyeOffIcon } from "../design/icons";
import { describeError, useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import {
  changePasswordIssue,
  cooldownSecondsLeft,
  DEFAULT_NEXT,
  IDLE_INVITE_PREVIEW,
  IDLE_RATE_LIMIT,
  invitePreviewText,
  loginErrorHint,
  loginLanding,
  rateLimitText,
  readAuthQuery,
  reduceInvitePreview,
  reduceRateLimit,
  type AuthMode,
  type InvitePreview,
  type RateLimitState,
} from "./authState";
import styles from "./login.module.css";

/** 邀请码预览的防抖。比一次按键快，比一次「打完一个码」慢。 */
const INVITE_DEBOUNCE_MS = 400;

const FIELD_ID = {
  email: "auth-email",
  password: "auth-password",
  newPassword: "auth-new-password",
  confirmPassword: "auth-confirm-password",
  invite: "auth-invite",
} as const;

interface Message {
  kind: "error" | "success";
  text: string;
  /** 跟在裁决后面的一句引导。只有 401 才有（见 authState.loginErrorHint）。 */
  hint?: string | undefined;
}

const COPY: Record<AuthMode, { title: string; tip: string; submit: string }> = {
  login: {
    title: "登录",
    tip: "用已获准的邮箱账号进入工作台。",
    submit: "登录",
  },
  register: {
    title: "注册",
    tip: "当前仅限邀请注册，请向站长申请邀请码。",
    submit: "提交申请",
  },
  change: {
    title: "修改密码",
    tip: "输入当前密码，再设置一个只有你知道的新密码。修改后会保留当前登录。",
    submit: "更新密码",
  },
};

const TABS: ReadonlyArray<{ value: Exclude<AuthMode, "change">; label: string }> = [
  { value: "login", label: "登录" },
  { value: "register", label: "注册" },
];

/* ── 显示/隐藏口令 ────────────────────────────────────────────────────── */

function RevealToggle({
  revealed,
  subject,
  onToggle,
}: {
  revealed: boolean;
  /** 「密码」「新密码」「确认新密码」——拼进无障碍名里。 */
  subject: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.reveal}
      data-press="lift"
      aria-pressed={revealed}
      aria-label={`${revealed ? "隐藏" : "显示"}${subject}`}
      onClick={onToggle}
    >
      {revealed ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
    </button>
  );
}

/* ── 页面 ─────────────────────────────────────────────────────────────── */

export function LoginPage() {
  const [query] = useState(() => readAuthQuery(window.location.search));

  const [passwordSaved, setPasswordSaved] = useState(false);
  const [mode, setMode] = useState<AuthMode>(query.mode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [invite, setInvite] = useState(query.invite);
  const [revealed, setRevealed] = useState({ password: false, next: false, confirm: false });
  const [message, setMessage] = useState<Message | null>(null);
  const [preview, setPreview] = useState<InvitePreview>(IDLE_INVITE_PREVIEW);
  const [rateLimit, setRateLimit] = useState<RateLimitState>(IDLE_RATE_LIMIT);
  const [clock, setClock] = useState(() => Date.now());
  /**
   * 登录时服务端回的角色，只在「登录成功但要先改密」这条路上留着。
   *
   * 它的唯一用途是改密成功后决定落点（见下面的 loginLanding）。直接落在
   * `?mode=change` 的人这里是 null——那时前端不知道角色，也就不做任何降级。
   */
  const [sessionRole, setSessionRole] = useState<string | null>(null);
  /**
   * 「渲染完之后把焦点放到这里」。
   *
   * 不能在事件处理器里直接 focus()：那时目标控件还没被渲染出来（切到改密模式
   * 才会出现新密码那两行，切走才会出现邮箱行），focus() 会打在一个不存在的
   * 元素上，焦点掉回 <body>，键盘用户的位置就丢了。所以记下 id，等提交到
   * DOM 之后由 effect 执行。
   */
  const [focusTarget, setFocusTarget] = useState<string | null>(null);

  const formRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    if (!focusTarget) return;
    document.getElementById(focusTarget)?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  /* 限流冷却：只在冷却期间跑计时器，到点就自己停。 */
  useEffect(() => {
    if (rateLimit.until === 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setClock(now);
      // 冷却到点只解开按钮（until 归零），**不清 strikes**：
      // 下一次再撞上 429 仍然算「连续第二次」，该升级就升级。
      if (now >= rateLimit.until) {
        setRateLimit((current) => ({ strikes: current.strikes, until: 0 }));
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [rateLimit.until]);
  const cooldownLeft = cooldownSecondsLeft(rateLimit, clock);

  /* 邀请码预览：防抖 400ms，切走模式或改码就把上一次请求取消掉。 */
  useEffect(() => {
    if (mode !== "register") {
      setPreview(IDLE_INVITE_PREVIEW);
      return;
    }
    const code = invite.trim();
    setPreview((current) => reduceInvitePreview(current, { type: "code", code }));
    if (!code) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      previewInvite(code, controller.signal)
        .then((result) => {
          setPreview((current) =>
            reduceInvitePreview(current, {
              type: "resolved",
              valid: result.valid,
              label: result.label,
            }),
          );
        })
        .catch(() => {
          // 取消不是失败：切模式 / 继续打字都会走到这里。
          if (controller.signal.aborted) return;
          setPreview((current) => reduceInvitePreview(current, { type: "failed" }));
        });
    }, INVITE_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [invite, mode]);

  const switchMode = useCallback((value: AuthMode, note?: Message) => {
    setMode(value);
    setMessage(note ?? null);
    setRevealed({ password: false, next: false, confirm: false });
  }, []);

  const resetForm = useCallback(() => {
    setEmail("");
    setPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setRevealed({ password: false, next: false, confirm: false });
  }, []);

  const submit = useAsyncAction(
    async () => {
      const form = formRef.current;
      if (!form) return;
      setMessage(null);
      // 原生校验（required / type=email / minlength / maxlength）。表单上挂了
      // noValidate，所以浏览器不会自己拦提交，这里显式问它一次并把气泡弹出来。
      if (!form.reportValidity()) return;

      if (mode === "change") {
        const issue = changePasswordIssue(newPassword, confirmPassword);
        if (issue) {
          setMessage({ kind: "error", text: issue });
          return;
        }
        await changePassword(password, newPassword);
        resetForm();
        setPasswordSaved(true);
        setFocusTarget("password-continue");
        return;
      }

      if (mode === "register") {
        const result = await register(email.trim(), password, invite);
        // 邀请码有效时服务端已经建好会话，`redirect` 是 `/`；
        // 这里仍然自己决定去处，只把它当「已开通」的信号。
        if (result.redirect || result.user) {
          window.location.assign(DEFAULT_NEXT);
          return;
        }
        setMessage({
          kind: "success",
          text: result.detail ?? "注册申请已提交，请等待管理员审核",
        });
        resetForm();
        return;
      }

      const result = await login(email.trim(), password);
      setSessionRole(result.user?.role ?? null);
      if (result.user?.must_change_password) {
        // 不跳转：跳过去也会被中间件弹回来（它只放行 /api/me、/api/logout、
        // /api/change-password），用户会看见一次莫名其妙的闪跳。
        switchMode("change", { kind: "error", text: "首次登录请先修改密码" });
        setFocusTarget(FIELD_ID.newPassword);
        return;
      }
      // 会员带着 `?next=/admin` 进来时不要先跳过去再被中间件 302 回来：
      // 登录响应里已经有角色，落点在这里就能定死（见 authState.loginLanding）。
      const landing = loginLanding(query.next, result.user?.role ?? null);
      window.location.assign(landing);
    },
    {
      // 反馈只走表单内的那一行，不发 toast：这一页没有别的内容会把它挡住。
      silent: true,
      onSuccess: () => {
        // 注册成功会停在本页，连续 429 的计数不该跨过一次成功继续攒。
        setRateLimit((current) => reduceRateLimit(current, { type: "settled" }));
      },
      onError: (error) => {
        const status = error instanceof ApiError ? error.status : null;
        if (status === 429) {
          const now = Date.now();
          // 这里读的是本次渲染的 rateLimit：按钮在冷却期间是禁用的，
          // 所以两次 429 之间必然隔着一次重渲染，读到的一定是最新值。
          // 服务端现在会发 Retry-After（限流器算得出准确的解封时刻），
          // 有它就照着倒数，没有才回落到本地那两档固定冷却。
          const next = reduceRateLimit(rateLimit, {
            type: "limited",
            now,
            retryAfterMs: error instanceof ApiError ? error.retryAfterMs : null,
          });
          setRateLimit(next);
          setClock(now);
          setMessage({ kind: "error", text: rateLimitText(next, describeError(error)) });
          return;
        }
        setRateLimit((current) => reduceRateLimit(current, { type: "settled" }));
        const hint = loginErrorHint(mode, status);
        setMessage({
          kind: "error",
          text: describeError(error),
          ...(hint ? { hint } : {}),
        });
      },
    },
  );

  const signOut = useAsyncAction(
    async () => {
      await endSession();
      window.location.assign("/login");
    },
    { silent: true, onError: (error) => setMessage({ kind: "error", text: describeError(error) }) },
  );

  const runSubmit = useCallback(() => {
    void submit.run();
  }, [submit]);

  const copy = COPY[mode];
  const busy = submit.pending;
  const previewLine = invitePreviewText(preview);
  const continueAfterChange = () => {
    const landing = loginLanding(query.next, sessionRole);
    window.location.assign(landing);
  };

  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="auth-title">
        <div className={styles.brand}>
          <span className={styles.brandMark} aria-hidden="true">
            <BrandMark size={20} />
          </span>
          <span className={styles.brandName}>VideoTranscriber</span>
        </div>

        <h1 className={styles.title} id="auth-title">
          {passwordSaved ? "密码已更新" : copy.title}
        </h1>
        <p className={styles.tip}>{passwordSaved ? "新密码已生效，当前设备保持登录。准备好后再继续。" : copy.tip}</p>

        {mode !== "change" ? (
          <div className={styles.tabs} role="tablist" aria-label="账号操作">
            {TABS.map((tab, index) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                id={`auth-tab-${tab.value}`}
                aria-selected={mode === tab.value}
                aria-controls="auth-form"
                // roving tabindex：整组只占一个 Tab 位。
                tabIndex={mode === tab.value ? 0 : -1}
                className={cx(styles.tab, mode === tab.value && styles.tabActive)}
                data-press="lift"
                onClick={() => switchMode(tab.value)}
                onKeyDown={(event) => {
                  const go = (next: number) => {
                    const target = TABS[(next + TABS.length) % TABS.length];
                    if (!target) return;
                    event.preventDefault();
                    switchMode(target.value);
                    // roving tabindex：焦点要跟着选中的那一枚走，否则按一次
                    // 方向键之后 Tab 就从头开始了。
                    setFocusTarget(`auth-tab-${target.value}`);
                  };
                  if (event.key === "ArrowRight" || event.key === "ArrowDown") go(index + 1);
                  else if (event.key === "ArrowLeft" || event.key === "ArrowUp") go(index - 1);
                  else if (event.key === "Home") go(0);
                  else if (event.key === "End") go(TABS.length - 1);
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        ) : null}

        {passwordSaved ? (
          <Button id="password-continue" variant="primary" size="lg" fullWidth
            onClick={continueAfterChange}>继续使用</Button>
        ) : <form
          id="auth-form"
          className={styles.form}
          ref={formRef}
          // 浏览器自己的拦截会在我们清掉上一条消息之前弹气泡，顺序就乱了；
          // 校验时机由 submit 里的 reportValidity() 决定。
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            runSubmit();
          }}
        >
          {mode !== "change" ? (
            <Field
              id={FIELD_ID.email}
              name="email"
              label="邮箱"
              type="email"
              value={email}
              onChange={setEmail}
              required
              maxLength={254}
              autoFocus
              autoComplete="username"
              placeholder="name@example.com"
              hint="只用于登录，不会公开显示。"
              disabled={busy}
              onSubmit={runSubmit}
            />
          ) : null}

          <Field
            id={FIELD_ID.password}
            name="password"
            label={mode === "change" ? "当前密码" : "密码"}
            type={revealed.password ? "text" : "password"}
            value={password}
            onChange={setPassword}
            required
            minLength={10}
            maxLength={200}
            autoFocus={mode === "change"}
            autoComplete={mode === "register" ? "new-password" : "current-password"}
            // 登录模式也说这一句：minlength=10 在登录时同样生效，不先说清楚，
            // 用户提交时会撞上一句浏览器原生的「请将文本加长至 10 个字符」。
            // 改密模式下这一行归「新密码」，当前密码不重复。
            hint={mode === "change" ? undefined : "至少 10 个字符。"}
            disabled={busy}
            onSubmit={runSubmit}
            trailing={
              <RevealToggle
                revealed={revealed.password}
                subject={mode === "change" ? "当前密码" : "密码"}
                onToggle={() =>
                  setRevealed((current) => ({ ...current, password: !current.password }))
                }
              />
            }
          />

          {mode === "change" ? (
            <>
              <Field
                id={FIELD_ID.newPassword}
                name="new-password"
                label="新密码"
                type={revealed.next ? "text" : "password"}
                value={newPassword}
                onChange={setNewPassword}
                required
                minLength={10}
                maxLength={200}
                autoComplete="new-password"
                hint="至少 10 个字符。"
                disabled={busy}
                onSubmit={runSubmit}
                trailing={
                  <RevealToggle
                    revealed={revealed.next}
                    subject="新密码"
                    onToggle={() =>
                      setRevealed((current) => ({ ...current, next: !current.next }))
                    }
                  />
                }
              />
              <Field
                id={FIELD_ID.confirmPassword}
                name="confirm-password"
                label="确认新密码"
                type={revealed.confirm ? "text" : "password"}
                value={confirmPassword}
                onChange={setConfirmPassword}
                required
                minLength={10}
                maxLength={200}
                autoComplete="new-password"
                disabled={busy}
                onSubmit={runSubmit}
                trailing={
                  <RevealToggle
                    revealed={revealed.confirm}
                    subject="确认新密码"
                    onToggle={() =>
                      setRevealed((current) => ({ ...current, confirm: !current.confirm }))
                    }
                  />
                }
              />
            </>
          ) : null}

          {mode === "register" ? (
            <Field
              id={FIELD_ID.invite}
              name="invite"
              required
              label="邀请码"
              value={invite}
              onChange={setInvite}
              // 服务端发的码是 secrets.token_urlsafe(12) —— 16 个字符。留到 64
              // 是给「连着前后空格一起粘进来」留的余量，不是一条业务规则。
              maxLength={64}
              autoComplete="off"
              className={cx(styles.inviteField, "mono")}
              // 预览行占的就是 hint 的位置，所以这一行**永远在**：
              // 让它在「有码 / 没码」之间出现又消失会把下面的按钮顶来顶去。
              hint={
                <span
                  className={cx(styles.previewLine, preview.state === "invalid" && styles.previewBad)}
                  aria-live="polite"
                >
                  {previewLine ?? "请填写站长提供的有效邀请码。"}
                </span>
              }
              disabled={busy}
              onSubmit={runSubmit}
            />
          ) : null}

          {/* 报错行排在按钮**之后**，阅读顺序也对得上：「按了什么」在上，
              「结果是什么」在下。这一行长出来只会往下推它下面的东西，
              按钮的 y 由它上面的东西唯一决定（真实浏览器实测：报错前后
              按钮 top 一致）。 */}
          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            loading={busy}
            loadingLabel="提交中…"
            disabled={cooldownLeft > 0}
          >
            {cooldownLeft > 0 ? `请稍候 ${cooldownLeft} 秒` : copy.submit}
          </Button>

          {message ? (
            <p
              className={styles.message}
              data-kind={message.kind}
              role={message.kind === "error" ? "alert" : "status"}
            >
              {message.text}
              {message.hint ? (
                <span className={styles.messageHint}>{message.hint}</span>
              ) : null}
            </p>
          ) : null}

          {mode === "login" ? (
            <details className={styles.messageHint}>
              <summary>忘记密码？</summary>
              <p>请联系站长重置密码。拿到临时密码后在这里登录，再设置新密码；已登录时可从账号菜单直接修改。</p>
            </details>
          ) : null}

          {mode === "change" ? (
            <Button
              variant="ghost"
              className={styles.signOut}
              loading={signOut.pending}
              onClick={() => void signOut.run()}
            >
              退出登录
            </Button>
          ) : null}
        </form>}
      </section>
    </main>
  );
}
