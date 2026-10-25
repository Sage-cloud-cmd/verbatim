import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { passwordWeakness } from "@verbatim/core";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { authClient, replaceWeakPassword } from "../api/auth";
import { describeAuthError, describeReplaceError } from "../api/authErrors";
import { discardEarly } from "../api/early";
import { whoIsSignedIn } from "../api/queries";
import { CopyButton } from "../components/CopyButton";
import { Icon } from "../components/Icon";
import { initialOf } from "../components/TopBar";
import { TranscriptDemo } from "../features/login/TranscriptDemo";
import { randomPassword } from "../lib/password";
import { safeRedirect } from "../lib/redirect";
import { useMediaQuery, useReducedMotion } from "../lib/useMediaQuery";
import { useTitle } from "../lib/useTitle";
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
    const me = await whoIsSignedIn(context.queryClient).catch(() => null);
    if (me) throw redirect({ href: safeRedirect(search.redirect) });
  },
  component: LoginPage,
});

type Field = "email" | "password" | "newPassword";
type Failure = { message: string; field: Field | null; banned: boolean };
/**
 * `replace`: the password was the right one but too easy to guess, so the server signed nobody
 * in. The card asks for a new one, saves it and signs in with it.
 */
type Pane = "signIn" | "replace";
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
  useTitle("登录");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [failure, setFailure] = useState<Failure | null>(null);
  const [shakes, setShakes] = useState(0);
  const [pane, setPane] = useState<Pane>("signIn");
  const [newPassword, setNewPassword] = useState("");
  const [showNew, setShowNew] = useState(false);
  /** The password 随机生成 last made: while it is the one in the field, it can be copied. */
  const [generated, setGenerated] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const newRef = useRef<HTMLInputElement>(null);
  const destination = safeRedirect(target);

  function fail(message: string, field: Field | null, banned = false) {
    setPhase({ kind: "idle" });
    setFailure({ message, field, banned });
    setShakes((n) => n + 1);
    // Whichever pane is showing has one of the two password fields.
    const input = field === "email" ? emailRef : field === "newPassword" ? newRef : passwordRef;
    (input.current ?? newRef.current)?.focus();
  }

  // A pane opens with the cursor where the typing goes: the new password, or, back at signing
  // in, the field the message is about.
  const shownPane = useRef(pane);
  useEffect(() => {
    if (shownPane.current === pane) return;
    shownPane.current = pane;
    const input = pane === "replace" ? newRef : failure?.field === "email" ? emailRef : passwordRef;
    input.current?.focus();
  }, [pane, failure]);

  // On a computer the page opens with the cursor in 邮箱, ready to type. Not on a phone: there the
  // keyboard would come up over the page before the person has looked at it.
  const typesOnKeyboard = useMediaQuery("(hover: hover) and (pointer: fine)");
  const focusedOnArrival = useRef(false);
  useEffect(() => {
    if (!typesOnKeyboard || focusedOnArrival.current) return;
    focusedOnArrival.current = true;
    if (document.activeElement === null || document.activeElement === document.body)
      emailRef.current?.focus();
  }, [typesOnKeyboard]);

  /** Signed in: what follows is the check mark, the welcome, and the page they were headed to. */
  function enter(name: string) {
    // What was asked for before belongs to nobody now. The page being entered is got ready
    // while the welcome shows (who this is, its code, its first data), not after.
    discardEarly();
    queryClient.clear();
    // An address rather than a typed route, as `navigate` below takes it.
    const entering = { href: destination } as Parameters<typeof router.preloadRoute>[0];
    void router.preloadRoute(entering).catch(() => undefined);
    setPhase({ kind: "done", name: name.trim() || email.trim() });
  }

  function showPane(next: Pane) {
    setPane(next);
    setNewPassword("");
    setShowNew(false);
    setGenerated(null);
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
        // The right password, and too easy to guess: the server's words are for a page without
        // this pane, and say to refresh; here the pane itself says what to do.
        if (code === "PASSWORD_TOO_WEAK") {
          setPhase({ kind: "idle" });
          return showPane("replace");
        }
        const message = describeAuthError(result.error, "登录失败，请稍后再试。");
        if (code === "INVALID_EMAIL_OR_PASSWORD")
          return fail(`${message}忘了密码请联系管理员重设。`, "password");
        if (code === "BANNED_USER") return fail(message, "email", true);
        if (code === "INVALID_EMAIL") return fail(message, "email");
        return fail(message, null);
      }
      enter(result.data.user.name);
    } catch {
      fail("网络连接失败，请检查网络后重试。", null);
    }
  }

  async function replace(event: FormEvent) {
    event.preventDefault();
    if (phase.kind !== "idle") return;
    const address = email.trim();
    if (newPassword.length < 10) return fail("新密码至少 10 个字符。", "newPassword");
    // The server judges it again, knowing the name on the account as well.
    const weak = passwordWeakness(newPassword, { email: address });
    if (weak) {
      return fail(`新密码${weak}。换一个更长、没有规律的，或者点「随机生成」。`, "newPassword");
    }
    setPhase({ kind: "busy" });
    setFailure(null);
    try {
      const { error } = await replaceWeakPassword({ email: address, password, newPassword });
      if (error) {
        const told = describeReplaceError(error);
        if (!told.back) return fail(told.message, told.newPassword ? "newPassword" : null);
        // The password that led here opens nothing any more: back to signing in, without it.
        showPane("signIn");
        setPassword("");
        return fail(told.message, told.banned ? "email" : "password", told.banned);
      }
    } catch {
      return fail("网络连接失败，请检查网络后重试。", null);
    }
    // Saved: the new password is the password now, whatever becomes of the sign-in below.
    setPassword(newPassword);
    try {
      const result = await authClient.signIn.email({ email: address, password: newPassword });
      if (!result.error) return enter(result.data.user.name);
    } catch {
      // Told the same way as a sign-in the server refused.
    }
    // Rare (the network dropped in between, or the server is holding this address back for a few
    // seconds after several sign-ins): the sign-in form comes back with the new password in it.
    showPane("signIn");
    fail("新密码已经保存，但这一次没有登录上。请再点一次「登录」。", null);
  }

  function generate() {
    const made = randomPassword();
    setNewPassword(made);
    setGenerated(made);
    // A password nobody has seen cannot be kept: it shows, and can be copied.
    setShowNew(true);
    if (failure?.field === "newPassword") setFailure(null);
    newRef.current?.focus();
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
        () => void router.navigate({ href: destination, replace: true }),
        reduced ? 0 : ENTER_MS,
      );
      return () => window.clearTimeout(timer);
    }
  }, [phase, reduced, router, destination]);

  function edit(field: Field, value: string) {
    (field === "email" ? setEmail : field === "newPassword" ? setNewPassword : setPassword)(value);
    if (failure?.field === field) setFailure(null);
  }

  const trackCaps = (event: KeyboardEvent<HTMLInputElement>) => {
    setCapsLock(event.getModifierState("CapsLock"));
  };

  const entering = phase.kind === "entering";
  const welcomeName = phase.kind === "done" || phase.kind === "entering" ? phase.name : "";

  // Shared by the two panes: each has one password field, a message and a button.
  const capsNote = (
    <div className="reveal" data-open={capsLock && passwordFocused}>
      <div>
        <p className="login-caps">
          <Icon name="keyboard_capslock" />
          大写锁定已打开
        </p>
      </div>
    </div>
  );
  const failureNote = (
    <div className="reveal" data-open={failure !== null}>
      <div>
        <p className="note note-error" role="alert">
          <Icon name={failure?.banned ? "block" : "error"} />
          {failure?.message ?? " "}
        </p>
      </div>
    </div>
  );
  const submitButton = (idle: string, busy: string) => (
    <button type="submit" className="login-submit" data-phase={phase.kind}>
      {phase.kind === "idle" ? (
        <>
          {idle}
          <Icon name="arrow_forward" />
        </>
      ) : phase.kind === "busy" ? (
        <>
          <span className="spinner" />
          {busy}
        </>
      ) : (
        <Icon name="check" className="login-check" />
      )}
    </button>
  );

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
            {pane === "signIn" ? (
              <>
                <form key="signIn" className="login-form" onSubmit={submit} noValidate>
                  <div className="login-head">
                    <h2>登录</h2>
                    <p>用管理员给你的邮箱和密码登录。</p>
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

                  {capsNote}
                  {failureNote}
                  {submitButton("登录", "登录中")}
                </form>
                <p className="login-foot">没有账号？请联系管理员开通。</p>
              </>
            ) : (
              <>
                <form key="replace" className="login-form" onSubmit={replace} noValidate>
                  <div className="login-head">
                    <h2>先换一个密码</h2>
                    <p>
                      你现在的密码太容易被猜到，要换一个才能登录。保存后直接进入，以后都用新密码。
                    </p>
                  </div>
                  {/* Whose password this is, for the browser's password manager. */}
                  <input type="text" autoComplete="username" value={email.trim()} hidden readOnly />

                  <div
                    className="float float-password"
                    data-filled={newPassword !== ""}
                    data-invalid={failure?.field === "newPassword"}
                    data-masked={!showNew && newPassword !== ""}
                  >
                    <label className="float-hit">
                      <span className="float-label">新密码（至少 10 个字符）</span>
                      <input
                        ref={newRef}
                        type={showNew ? "text" : "password"}
                        autoComplete="new-password"
                        autoCapitalize="none"
                        spellCheck={false}
                        maxLength={200}
                        value={newPassword}
                        aria-invalid={failure?.field === "newPassword"}
                        onChange={(e) => edit("newPassword", e.target.value)}
                        onFocus={() => setPasswordFocused(true)}
                        onBlur={() => setPasswordFocused(false)}
                        onKeyDown={trackCaps}
                        onKeyUp={trackCaps}
                      />
                    </label>
                    <button
                      type="button"
                      className="float-eye"
                      aria-label={showNew ? "隐藏密码" : "显示密码"}
                      title={showNew ? "隐藏密码" : "显示密码"}
                      aria-pressed={showNew}
                      onClick={() => {
                        setShowNew((s) => !s);
                        newRef.current?.focus();
                      }}
                    >
                      <Icon name={showNew ? "visibility_off" : "visibility"} />
                    </button>
                  </div>
                  <div className="field-row">
                    <button type="button" className="btn btn-gray btn-sm" onClick={generate}>
                      <Icon name="casino" />
                      随机生成
                    </button>
                    {generated !== null && generated === newPassword ? (
                      <CopyButton text={generated} className="btn btn-gray btn-sm" />
                    ) : null}
                  </div>

                  {capsNote}
                  {failureNote}
                  {submitButton("保存并登录", "保存中")}
                </form>
                <button
                  type="button"
                  className="btn btn-gray"
                  disabled={phase.kind !== "idle"}
                  onClick={() => {
                    setFailure(null);
                    showPane("signIn");
                  }}
                >
                  返回登录
                </button>
              </>
            )}
          </div>

          <div className="login-welcome" data-shown={entering} aria-live="polite">
            {entering ? (
              <>
                <span className="login-avatar">{initialOf({ name: welcomeName, email })}</span>
                <h2>欢迎回来，{welcomeName}</h2>
                <p>{destination === "/" ? "正在进入视频库…" : "正在回到刚才的页面…"}</p>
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
