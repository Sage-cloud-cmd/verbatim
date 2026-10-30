import { Link } from "@tanstack/react-router";
import {
  AcceptInviteRequest,
  type AcceptInviteResponse,
  type InviteInfo,
  type Me,
} from "@verbatim/contract";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { authClient } from "../../api/auth";
import { ApiError, api } from "../../api/client";
import { describeError } from "../../api/errors";
import { createInviteClient, type InviteClient } from "../../api/invite";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../components/icons.gen";
import { Logo } from "../../components/Logo";
import { initialOf } from "../../components/TopBar";
import { toast } from "../../components/toast";
import { inviteCode } from "./code";

type Invite =
  | { kind: "loading" }
  /** No code, a damaged one, or one the server does not know. */
  | { kind: "invalid" }
  /** The server was not reached, or answered with something else than the invitation. */
  | { kind: "unreachable" }
  /** This address has asked too often for the moment. */
  | { kind: "limited" }
  | { kind: "known"; info: InviteInfo };

/** How long 「账号建好了」 stays up before the person is taken on. */
const ENTER_MS = 1_200;

/** Where a person with an account goes: DeepTutor when this server feeds one, else the library. */
const destination = (deeptutor: boolean) => (deeptutor ? "/sso/deeptutor" : "/");
const product = (deeptutor: boolean) => (deeptutor ? "DeepTutor" : "Verbatim");

async function fetchInvite(client: InviteClient | null): Promise<Invite> {
  if (!client) return { kind: "invalid" };
  try {
    return { kind: "known", info: await client("getInvite") };
  } catch (e) {
    if (!(e instanceof ApiError)) return { kind: "unreachable" };
    if (e.code === "unauthorized" || e.code === "not_found") return { kind: "invalid" };
    return e.code === "limit_reached" ? { kind: "limited" } : { kind: "unreachable" };
  }
}

export function JoinPage() {
  const [code, setCode] = useState(() => inviteCode.read());
  const [invite, setInvite] = useState<Invite>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  /** Who this browser is signed in as. null: nobody. undefined: not known yet. */
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [joined, setJoined] = useState<AcceptInviteResponse | null>(null);
  const client = useMemo(() => (code ? createInviteClient(code) : null), [code]);

  // The code leaves the address bar as soon as the page has it; a second invitation opened in the
  // same tab (only the fragment changes) is picked up the same way.
  useEffect(() => {
    inviteCode.hide();
    const onHash = () => {
      if (window.location.hash.length <= 1) return;
      setCode(inviteCode.read());
      inviteCode.hide();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const whoAmI = useCallback(async () => {
    setMe(undefined);
    setMe(await api("me").catch(() => null));
  }, []);
  useEffect(() => void whoAmI(), [whoAmI]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is 「重试」 asking again
  useEffect(() => {
    let live = true;
    setInvite({ kind: "loading" });
    void fetchInvite(client).then((next) => {
      if (live) setInvite(next);
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  /** After a refused sign-up: has the invitation run out or been stopped meanwhile? */
  const recheck = useCallback(async () => {
    const next = await fetchInvite(client);
    if (next.kind !== "known" || next.info.state !== "open") setInvite(next);
    return next.kind === "known" && next.info.state === "open";
  }, [client]);

  // The account exists: the code has done its job, and after a moment the person is taken on.
  useEffect(() => {
    if (!joined) return;
    inviteCode.forget();
    const timer = window.setTimeout(
      () => window.location.assign(destination(joined.deeptutor)),
      ENTER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [joined]);

  // Back from where they were taken (the browser restores the page as it was left): they have an
  // account and are signed in now, so the page asks again who they are.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setJoined(null);
      void whoAmI();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, [whoAmI]);

  const info = invite.kind === "known" ? invite.info : null;
  const deeptutor = joined?.deeptutor ?? info?.deeptutor ?? false;
  const retry = (
    <button type="button" className="btn btn-tinted" onClick={() => setAttempt((n) => n + 1)}>
      <Icon name="refresh" />
      重试
    </button>
  );
  const askAgain = `请联系邀请你的人${info?.inviterName ? `（${info.inviterName}）` : ""}再要一个。`;

  let view: ReactNode;
  if (joined) {
    view = (
      <Message icon="check" tone="ok" title="账号建好了">
        <span className="join-entering" role="status">
          <span className="spinner small" />
          正在进入 {product(joined.deeptutor)}…
        </span>
      </Message>
    );
  } else if (me === undefined || invite.kind === "loading") {
    view = (
      <p className="join-loading" role="status">
        <span className="spinner" />
        正在打开邀请…
      </p>
    );
  } else if (me) {
    view = <SignedIn me={me} deeptutor={deeptutor} onSignedOut={() => setMe(null)} />;
  } else if (invite.kind === "invalid") {
    view = (
      <Message icon="link_off" title="这个邀请链接打不开" login={deeptutor}>
        链接可能没复制完整。请联系邀请你的人再要一个。
      </Message>
    );
  } else if (invite.kind === "unreachable") {
    view = (
      <Message icon="wifi_off" title="连不上服务器" action={retry}>
        检查一下网络，再试一次。
      </Message>
    );
  } else if (invite.kind === "limited") {
    view = (
      <Message icon="schedule" title="打开得太频繁了" action={retry}>
        过一分钟再试。
      </Message>
    );
  } else if (invite.info.state === "expired") {
    view = (
      <Message icon="schedule" title="这个邀请过期了" login={deeptutor}>
        {askAgain}
      </Message>
    );
  } else if (invite.info.state === "used_up") {
    view = (
      <Message icon="block" title="这个邀请的名额用完了" login={deeptutor}>
        {askAgain}
      </Message>
    );
  } else if (invite.info.state === "revoked") {
    view = (
      <Message icon="block" title="这个邀请已经停用了" login={deeptutor}>
        {askAgain}
      </Message>
    );
  } else if (client) {
    view = (
      <JoinForm
        key={code}
        client={client}
        info={invite.info}
        onJoined={setJoined}
        onRefused={recheck}
      />
    );
  }

  return (
    <div className="join">
      <header className="join-brand">
        <Logo />
        <b>Verbatim</b>
      </header>
      <main className="join-main">{view}</main>
    </div>
  );
}

/** 「已经有账号？去登录」: also for a friend who taps the group's link again on a new phone. */
function LoginLink({ deeptutor }: { deeptutor: boolean }) {
  return (
    <p className="join-login">
      已经有账号？
      <Link to="/login" search={{ redirect: destination(deeptutor) }}>
        去登录
      </Link>
    </p>
  );
}

function Message({
  icon,
  title,
  tone,
  action,
  login,
  children,
}: {
  icon: IconName;
  title: string;
  tone?: "ok";
  action?: ReactNode;
  /** Offer the way to the login page, bound for DeepTutor (true) or the library (false). */
  login?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="join-message" data-tone={tone}>
      <span className="join-message-icon">
        <Icon name={icon} />
      </span>
      <h1>{title}</h1>
      <p>{children}</p>
      {action}
      {login === undefined ? null : <LoginLink deeptutor={login} />}
    </section>
  );
}

/** This browser already has an account: no form, just the way on (or out, if it is someone else's). */
function SignedIn({
  me,
  deeptutor,
  onSignedOut,
}: {
  me: Me;
  deeptutor: boolean;
  onSignedOut: () => void;
}) {
  const [leaving, setLeaving] = useState(false);
  async function signOut() {
    setLeaving(true);
    try {
      const result = await authClient.signOut();
      if (result.error) throw result.error;
      onSignedOut();
    } catch {
      toast.error("退出时网络出错，请重试");
    } finally {
      setLeaving(false);
    }
  }
  return (
    <section className="join-message">
      <span className="avatar join-avatar">{initialOf(me)}</span>
      <h1>你已经登录了</h1>
      <p className="join-who">
        <b>{me.name.trim() || me.email}</b>
        <span>{me.email}</span>
      </p>
      <a className="btn btn-primary join-submit" href={destination(deeptutor)}>
        继续
        <Icon name="arrow_forward" />
      </a>
      <button type="button" className="join-quiet" disabled={leaving} onClick={signOut}>
        {leaving ? "正在退出…" : "不是你？退出登录"}
      </button>
    </section>
  );
}

type FieldName = "name" | "email" | "password";
const fields: FieldName[] = ["name", "email", "password"];

/** What is wrong with a field, by the contract's own rules; null when it would be accepted. */
function fieldError(field: FieldName, value: string): string | null {
  if (AcceptInviteRequest.shape[field].safeParse(value).success) return null;
  switch (field) {
    case "name":
      return value.trim() === "" ? "请填写名字" : "名字最多 50 个字";
    case "email":
      return value === "" ? "请填写邮箱" : "邮箱格式不对，检查一下";
    case "password":
      if (value === "") return "请设一个密码，至少 10 位";
      return value.length < 10 ? `密码至少 10 位，现在是 ${value.length} 位` : "密码最多 200 位";
  }
}

function JoinForm({
  client,
  info,
  onJoined,
  onRefused,
}: {
  client: InviteClient;
  info: InviteInfo;
  onJoined: (joined: AcceptInviteResponse) => void;
  /** The server would not take the sign-up; resolves false when the invitation is no longer open. */
  onRefused: () => Promise<boolean>;
}) {
  const id = useId();
  const [values, setValues] = useState({ name: "", email: "", password: "" });
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  /** The email already has an account: its error offers the login page. */
  const [taken, setTaken] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const inputs = useRef<Partial<Record<FieldName, HTMLInputElement | null>>>({});

  function edit(field: FieldName, value: string) {
    setValues((v) => ({ ...v, [field]: value }));
    // An error goes as soon as what was typed would be accepted, not only at the next try.
    if (errors[field]) {
      const typed = field === "email" ? value.trim() : value;
      setErrors((e) => ({ ...e, [field]: fieldError(field, typed) ?? undefined }));
    }
    if (field === "email") setTaken(false);
    setFailure(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    // Phone keyboards leave a space after a suggested address.
    const input = { ...values, email: values.email.trim() };
    const found = Object.fromEntries(
      fields.flatMap((field) => {
        const error = fieldError(field, input[field]);
        return error ? [[field, error]] : [];
      }),
    ) as Partial<Record<FieldName, string>>;
    setErrors(found);
    setTaken(false);
    setFailure(null);
    const firstWrong = fields.find((field) => found[field]);
    if (firstWrong) {
      inputs.current[firstWrong]?.focus();
      return;
    }
    setBusy(true);
    try {
      onJoined(await client("acceptInvite", { body: input }));
    } catch (e) {
      const code = e instanceof ApiError ? e.code : null;
      if (code === "conflict") {
        setTaken(true);
        setErrors({ email: "这个邮箱已经注册过了" });
        inputs.current.email?.focus();
        return;
      }
      // Refused because the invitation ran out or was stopped meanwhile? Then the page says so.
      if ((code === "forbidden" || code === "unauthorized") && !(await onRefused())) return;
      setFailure(
        describeError(e, {
          network: "网络断了，连上后再点一次",
          validation_failed: "名字、邮箱或密码不符合要求，检查一下",
          unauthorized: "这个邀请链接用不了了",
        }),
      );
    } finally {
      setBusy(false);
    }
  }

  const describedBy = (field: FieldName) => `${id}-${field}-hint`;
  const hint = (field: FieldName, text: string) => (
    <span
      id={describedBy(field)}
      className="join-hint"
      data-bad={errors[field] !== undefined}
      role={errors[field] ? "alert" : undefined}
    >
      {errors[field] ?? text}
      {field === "email" && taken ? (
        <>
          ，
          <Link to="/login" search={{ redirect: destination(info.deeptutor) }}>
            去登录
          </Link>
        </>
      ) : null}
    </span>
  );

  return (
    <section className="join-open">
      <h1>{info.inviterName ? `${info.inviterName} 邀请你加入` : "邀请你加入"}</h1>
      <p className="join-lead">
        {info.deeptutor
          ? "建好账号就能用 DeepTutor，你的学习助手：讲解、答疑、出题，也能把视频变成文字。"
          : "建好账号就能用 Verbatim：把视频变成带时间戳的文字和笔记。"}
      </p>
      <form className="join-form" onSubmit={submit} noValidate>
        <div className="join-field">
          <label htmlFor={`${id}-name`}>名字</label>
          <input
            ref={(el) => {
              inputs.current.name = el;
            }}
            id={`${id}-name`}
            className="join-input"
            name="name"
            autoComplete="nickname"
            enterKeyHint="next"
            maxLength={50}
            value={values.name}
            aria-invalid={errors.name !== undefined}
            aria-describedby={describedBy("name")}
            onChange={(e) => edit("name", e.target.value)}
          />
          {hint("name", "别人看到的你的称呼")}
        </div>
        <div className="join-field">
          <label htmlFor={`${id}-email`}>邮箱</label>
          <input
            ref={(el) => {
              inputs.current.email = el;
            }}
            id={`${id}-email`}
            className="join-input"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            value={values.email}
            aria-invalid={errors.email !== undefined}
            aria-describedby={describedBy("email")}
            onChange={(e) => edit("email", e.target.value)}
          />
          {hint("email", "以后用它登录")}
        </div>
        <div className="join-field">
          <label htmlFor={`${id}-password`}>密码</label>
          <div className="join-password">
            <input
              ref={(el) => {
                inputs.current.password = el;
              }}
              id={`${id}-password`}
              className="join-input"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              minLength={10}
              maxLength={200}
              value={values.password}
              aria-invalid={errors.password !== undefined}
              aria-describedby={describedBy("password")}
              onChange={(e) => edit("password", e.target.value)}
            />
            <button
              type="button"
              className="join-eye"
              aria-label={showPassword ? "隐藏密码" : "显示密码"}
              title={showPassword ? "隐藏密码" : "显示密码"}
              aria-pressed={showPassword}
              onClick={() => {
                setShowPassword((s) => !s);
                inputs.current.password?.focus();
              }}
            >
              <Icon name={showPassword ? "visibility_off" : "visibility"} />
            </button>
          </div>
          {hint("password", "至少 10 位")}
        </div>
        {failure ? (
          <p className="note note-error" role="alert">
            <Icon name="error" />
            <span className="note-text">{failure}</span>
          </p>
        ) : null}
        <button type="submit" className="btn btn-primary join-submit" disabled={busy}>
          {busy ? (
            <>
              <span className="spinner" />
              正在建账号…
            </>
          ) : (
            <>
              加入
              <Icon name="arrow_forward" />
            </>
          )}
        </button>
      </form>
      <LoginLink deeptutor={info.deeptutor} />
    </section>
  );
}
