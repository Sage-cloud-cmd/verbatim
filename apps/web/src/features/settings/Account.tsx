import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { authClient, describeAuthError } from "../../api/auth";
import { meQuery } from "../../api/queries";
import { type ExtensionPresence, pingExtension } from "../../lib/extension";

export function ExtensionSection() {
  const [presence, setPresence] = useState<ExtensionPresence | null | "checking">("checking");
  useEffect(() => {
    let alive = true;
    void pingExtension().then((p) => {
      if (alive) setPresence(p);
    });
    return () => {
      alive = false;
    };
  }, []);
  return (
    <section id="extension" className="settings-section" aria-labelledby="extension-title">
      <h2 id="extension-title">浏览器扩展</h2>
      <p className="muted">
        抖音、小鹅通、YouTube 的视频要在浏览器里用扩展导入；扩展连接后就能把当前页面交给 Verbatim。
      </p>
      <div className="card inline-row">
        <span>
          {presence === "checking"
            ? "正在检测扩展…"
            : presence === null
              ? "这个浏览器里没检测到 Verbatim 扩展。"
              : presence.paired
                ? `扩展已安装（${presence.version}），已连接。`
                : `扩展已安装（${presence.version}），还没连接。`}
        </span>
        <Link to="/connect/extension" className="button primary">
          {presence !== "checking" && presence?.paired ? "重新连接" : "连接扩展"}
        </Link>
      </div>
    </section>
  );
}

export function AccountSection() {
  const me = useQuery(meQuery).data;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [revokeOthers, setRevokeOthers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    if (next.length < 10) {
      setMessage({ tone: "error", text: "新密码至少 10 个字符" });
      return;
    }
    if (next !== repeat) {
      setMessage({ tone: "error", text: "两次输入的新密码不一样" });
      return;
    }
    setBusy(true);
    try {
      const result = await authClient.changePassword({
        currentPassword: current,
        newPassword: next,
        revokeOtherSessions: revokeOthers,
      });
      if (result.error) {
        setMessage({
          tone: "error",
          text: describeAuthError(result.error, "修改失败，请稍后再试"),
        });
        return;
      }
      setCurrent("");
      setNext("");
      setRepeat("");
      setMessage({
        tone: "ok",
        text: revokeOthers ? "密码已修改，其他设备已退出登录。" : "密码已修改。",
      });
    } catch {
      setMessage({ tone: "error", text: "网络连接失败，请检查网络后重试" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="account" className="settings-section" aria-labelledby="account-title">
      <h2 id="account-title">账号</h2>
      {me ? (
        <p>
          {me.name} · {me.email} · {me.role === "admin" ? "管理员" : "成员"}
        </p>
      ) : null}
      <form className="card narrow-form" onSubmit={submit}>
        <h3>修改密码</h3>
        <fieldset disabled={busy}>
          <input type="text" autoComplete="username" value={me?.email ?? ""} hidden readOnly />
          <label className="field">
            <span>当前密码</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          </label>
          <label className="field">
            <span>新密码（至少 10 个字符）</span>
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={10}
              maxLength={200}
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
          </label>
          <label className="field">
            <span>再输一次新密码</span>
            <input
              type="password"
              autoComplete="new-password"
              required
              value={repeat}
              onChange={(e) => setRepeat(e.target.value)}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={revokeOthers}
              onChange={(e) => setRevokeOthers(e.target.checked)}
            />
            <span>同时退出其他设备</span>
          </label>
          <button type="submit" className="primary">
            {busy ? "修改中…" : "修改密码"}
          </button>
        </fieldset>
        {message ? (
          <p
            className={`note note-${message.tone}`}
            role={message.tone === "error" ? "alert" : "status"}
          >
            {message.text}
          </p>
        ) : null}
      </form>
    </section>
  );
}
