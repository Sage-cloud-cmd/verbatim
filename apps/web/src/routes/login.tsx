import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { authClient, describeAuthError } from "../api/auth";
import { meQuery } from "../api/queries";
import { safeRedirect } from "../lib/redirect";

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

function LoginPage() {
  const { redirect: target, expired } = Route.useSearch();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await authClient.signIn.email({ email: email.trim(), password });
      if (result.error) {
        setError(describeAuthError(result.error, "登录失败，请稍后再试"));
        return;
      }
      queryClient.clear();
      await router.navigate({ href: safeRedirect(target), replace: true });
    } catch {
      setError("网络连接失败，请检查网络后重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <form className="card login-card" onSubmit={submit}>
        <h1>Verbatim</h1>
        <p className="muted">把视频变成带时间戳的文字</p>
        {expired ? (
          <p className="note note-warn" role="status">
            登录已过期，请重新登录。
          </p>
        ) : null}
        <label className="field">
          <span>邮箱</span>
          <input
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label className="field">
          <span>密码</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error ? (
          <p className="note note-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "登录中…" : "登录"}
        </button>
        <p className="muted small-text">没有账号？请联系管理员开通。</p>
      </form>
    </main>
  );
}
