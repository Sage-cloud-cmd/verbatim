import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { authClient, describeAuthError } from "../api/auth";
import { meQuery } from "../api/queries";
import { Icon } from "../components/Icon";
import { initialOf } from "../components/TopBar";
import { TranscriptDemo } from "../features/login/TranscriptDemo";
import { leadsToDeepTutor, safeRedirect } from "../lib/redirect";
import { useMediaQuery, useReducedMotion } from "../lib/useMediaQuery";
import "../features/login/login.css";
import { Logo } from "../components/Logo";

type LoginSearch = { redirect?: string; expired?: boolean };

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>): LoginSearch => ({
    redirect: typeof search.redirect === "string" ? search.redirect : undefined,
    expired: search.expired === true || search.expired === "true" ? true : undefined,
  }),
  // Already signed in: go straight to where they wanted to be.
  beforeLoad: async ({ context, search }) => {
    const me = await context.queryClient.fetchQuery(meQuery).catch(() => null);
    if (me) throw redirect({ href: safeRedirect(search.redirect) });
  },
  component: LoginPage,
});

type Field = "email" | "password";
type Failure = { message: string; field: Field | null; banned: boolean };
type Phase =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "done"; name: string }
  | { kind: "entering"; name: string };

/** After the check mark shows, the welcome screen, then the page the person was headed to. */
const DONE_MS = 700;
const ENTER_MS = 1_600;

function LoginPage() {
  const { redirect: target, expired } = Route.useSearch();
  const router = useRouter();
  const queryClient = useQueryClient();
  const wide = useMediaQuery("(min-width: 1024px)");
  const reduced = useReducedMotion();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [failure, setFailure] = useState<Failure | null>(null);
  const [shakes, setShakes] = useState(0);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const destination = safeRedirect(target);
  // Sent here by DeepTutor's own sign-in page (or the top bar): one account opens both.
  const toDeepTutor = leadsToDeepTutor(destination);

  function fail(message: string, field: Field | null, banned = false) {
    setPhase({ kind: "idle" });
    setFailure({ message, field, banned });
    setShakes((n) => n + 1);
    (field === "email" ? emailRef : passwordRef).current?.focus();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (phase.kind !== "idle") return;
    if (!email.trim()) return fail("请填写邮箱。", "email");
    if (!password) return fail("请填写密码。", "password");
    setPhase({ kind: "busy" });
    setFailure(null);
    try {
      const result = await authClient.signIn.email({ email: email.trim(), password });
      if (result.error) {
        const code = result.error.code;
        const message = describeAuthError(result.error, "登录失败，请稍后再试。");
        if (code === "INVALID_EMAIL_OR_PASSWORD") return fail(message, "password");
        if (code === "BANNED_USER") return fail(message, "email", true);
        if (code === "INVALID_EMAIL") return fail(message, "email");
        return fail(message, null);
      }
      setPhase({ kind: "done", name: result.data.user.name.trim() || email.trim() });
    } catch {
      fail("网络连接失败，请检查网络后重试。", null);
    }
  }

  // done → (check mark) → entering → (welcome, progress bar) → navigate.
  useEffect(() => {
    if (phase.kind === "done") {
      const timer = window.setTimeout(
        () => setPhase({ kind: "entering", name: phase.name }),
        DONE_MS,
      );
      return () => window.clearTimeout(timer);
    }
    if (phase.kind === "entering") {
      const timer = window.setTimeout(
        () => {
          queryClient.clear();
          void router.navigate({ href: destination, replace: true });
        },
        reduced ? 0 : ENTER_MS,
      );
      return () => window.clearTimeout(timer);
    }
  }, [phase, reduced, queryClient, router, destination]);

  function edit(field: Field, value: string) {
    (field === "email" ? setEmail : setPassword)(value);
    if (failure?.field === field) setFailure(null);
  }

  const trackCaps = (event: KeyboardEvent<HTMLInputElement>) => {
    setCapsLock(event.getModifierState("CapsLock"));
  };

  const entering = phase.kind === "entering";
  const welcomeName = phase.kind === "done" || phase.kind === "entering" ? phase.name : "";

  return (
    <main className="login">
      <div className="login-hero">
        <div className="login-brand">
          <Logo className="login-logo" />
          <b>Verbatim</b>
        </div>
        <h1 className="login-title">
          <span>把视频变成</span>
          <span>
            <em>带时间戳</em>的文字
          </span>
        </h1>
        <p className="login-sub">
          粘贴链接，几分钟后得到逐句转录和一份 AI 笔记。DeepTutor 直接读取，拿来讲解、出题。
        </p>
        {wide ? <TranscriptDemo /> : null}
      </div>

      <div className="login-side">
        <div className="login-rings" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </div>
        <div className="login-card" data-shake={shakes === 0 ? undefined : shakes % 2 ? "a" : "b"}>
          <div className="login-pane" data-hidden={entering} inert={entering}>
            <form className="login-form" onSubmit={submit} noValidate>
              <div className="login-head">
                <h2>{toDeepTutor ? "登录后进入 DeepTutor" : "登录"}</h2>
                <p>
                  {toDeepTutor
                    ? "DeepTutor 和 Verbatim 是同一个账号。登录后直接进去，不用再输一次密码。"
                    : "用管理员给你的邮箱和密码登录。"}
                </p>
              </div>
              {expired ? (
                <p className="note note-warn" role="status">
                  <Icon name="schedule" />
                  登录已过期，请重新登录。
                </p>
              ) : null}

              <label
                className="float"
                data-filled={email !== ""}
                data-invalid={failure?.field === "email"}
              >
                <span className="float-label">邮箱</span>
                <input
                  ref={emailRef}
                  type="email"
                  inputMode="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={email}
                  aria-invalid={failure?.field === "email"}
                  onChange={(e) => edit("email", e.target.value)}
                />
              </label>

              <div
                className="float float-password"
                data-filled={password !== ""}
                data-invalid={failure?.field === "password"}
                data-masked={!showPassword && password !== ""}
              >
                <label className="float-hit">
                  <span className="float-label">密码</span>
                  <input
                    ref={passwordRef}
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    value={password}
                    aria-invalid={failure?.field === "password"}
                    onChange={(e) => edit("password", e.target.value)}
                    onFocus={() => setPasswordFocused(true)}
                    onBlur={() => setPasswordFocused(false)}
                    onKeyDown={trackCaps}
                    onKeyUp={trackCaps}
                  />
                </label>
                <button
                  type="button"
                  className="float-eye"
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  title={showPassword ? "隐藏密码" : "显示密码"}
                  aria-pressed={showPassword}
                  onClick={() => {
                    setShowPassword((s) => !s);
                    passwordRef.current?.focus();
                  }}
                >
                  <Icon name={showPassword ? "visibility_off" : "visibility"} />
                </button>
              </div>

              <div className="reveal" data-open={capsLock && passwordFocused}>
                <div>
                  <p className="login-caps">
                    <Icon name="keyboard_capslock" />
                    大写锁定已打开
                  </p>
                </div>
              </div>

              <div className="reveal" data-open={failure !== null}>
                <div>
                  <p className="note note-error" role="alert">
                    <Icon name={failure?.banned ? "block" : "error"} />
                    {failure?.message ?? " "}
                  </p>
                </div>
              </div>

              <button type="submit" className="login-submit" data-phase={phase.kind}>
                {phase.kind === "idle" ? (
                  <>
                    登录
                    <Icon name="arrow_forward" />
                  </>
                ) : phase.kind === "busy" ? (
                  <>
                    <span className="spinner" />
                    登录中
                  </>
                ) : (
                  <Icon name="check" className="login-check" />
                )}
              </button>
            </form>
            <p className="login-foot">没有账号？请联系管理员开通。</p>
          </div>

          <div className="login-welcome" data-shown={entering} aria-live="polite">
            {entering ? (
              <>
                <span className="login-avatar">{initialOf({ name: welcomeName, email })}</span>
                <h2>欢迎回来，{welcomeName}</h2>
                <p>
                  {toDeepTutor
                    ? "正在进入 DeepTutor…"
                    : destination === "/"
                      ? "正在进入视频库…"
                      : "正在回到刚才的页面…"}
                </p>
                <div className="login-enter">
                  <div />
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </main>
  );
}
