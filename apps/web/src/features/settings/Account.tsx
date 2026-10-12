import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ExtensionRelease } from "@verbatim/contract";
import { isNewerVersion, passwordWeakness } from "@verbatim/core";
import { type FormEvent, useId, useMemo, useState } from "react";
import { authClient } from "../../api/auth";
import { describeAuthError } from "../../api/authErrors";
import { meQuery } from "../../api/queries";
import { Icon, type IconName } from "../../components/Icon";
import { Segmented } from "../../components/Segmented";
import { Field, Sheet, Switch, useSheetGuard, useStillOpen } from "../../components/Sheet";
import { initialOf } from "../../components/TopBar";
import { toast } from "../../components/toast";
import { currentBrowser } from "../../lib/browser";
import type { ExtensionPresence } from "../../lib/extension";
import { readTheme, setTheme, type ThemeChoice } from "../../lib/theme";
import { useExtensionPresence, useExtensionRelease } from "../../lib/useExtension";
import { entries } from "../mobile/mobileGuide";

type ExtensionState = ExtensionPresence | null | undefined;

function extensionView(
  presence: ExtensionState,
  release: ExtensionRelease | null | undefined,
): {
  title: string;
  sub: string;
  icon: IconName;
  tone: "mute" | "warn" | "on";
  action: { label: string; primary: boolean } | null;
} {
  if (presence === undefined)
    return {
      title: "正在检测扩展…",
      sub: "稍等一下。",
      icon: "progress_activity",
      tone: "mute",
      action: null,
    };
  if (presence === null)
    return {
      title: "没装 Verbatim 扩展",
      sub: "在电脑的 Chrome 或 Edge 里装，跟着步骤走大约 2 分钟。",
      icon: "extension_off",
      tone: "mute",
      action: { label: "安装扩展", primary: true },
    };
  const latest = release && isNewerVersion(release.version, presence.version) ? release : null;
  if (!presence.paired)
    return {
      title: "扩展已安装，还没连接",
      sub: `版本 ${presence.version}${latest ? ` · 有新版本 ${latest.version}` : ""}`,
      icon: "link_off",
      tone: "warn",
      action: { label: "连接扩展", primary: true },
    };
  if (latest)
    return {
      title: `有新版本 ${latest.version}（当前 ${presence.version}）`,
      sub: "更新只要 1 分钟，连接会保留。",
      icon: "downloading",
      tone: "warn",
      action: { label: "更新", primary: true },
    };
  return {
    title: "扩展已连接",
    sub: `版本 ${presence.version}${release ? " · 已是最新" : ""}`,
    icon: "check_circle",
    tone: "on",
    action: { label: "重新连接", primary: false },
  };
}

/** 手机和平板: where the phone page (/mobile) is found again. */
function MobileBlock() {
  const { label, title, sub } = entries.settings;
  return (
    <div className="settings-block">
      <h2 className="eyebrow settings-block-label">{label}</h2>
      <div className="group">
        <Link to="/mobile" className="group-row">
          <span className="group-icon">
            <Icon name="smartphone" />
          </span>
          <span className="group-text">
            <b>{title}</b>
            <span>{sub}</span>
          </span>
          <Icon name="chevron_right" className="group-chevron" />
        </Link>
      </div>
    </div>
  );
}

/** The extension, and phones and tablets: on a phone, which cannot take the extension, phones first. */
export function ExtensionSection() {
  const onPhone = useMemo(() => currentBrowser().mobile, []);
  return onPhone ? (
    <>
      <MobileBlock />
      <ExtensionBlock />
    </>
  ) : (
    <>
      <ExtensionBlock />
      <MobileBlock />
    </>
  );
}

function ExtensionBlock() {
  const { presence } = useExtensionPresence();
  const release = useExtensionRelease();
  const view = extensionView(presence, release);
  return (
    <div className="settings-block">
      <h2 className="eyebrow settings-block-label">浏览器扩展</h2>
      <div className="group">
        <div className="group-row static">
          <span className="group-icon" data-tone={view.tone}>
            <Icon name={view.icon} className={presence === undefined ? "spin" : undefined} />
          </span>
          <span className="group-text">
            <b>{view.title}</b>
            <span>{view.sub}</span>
          </span>
          {view.action ? (
            <Link
              to="/connect/extension"
              className={view.action.primary ? "btn btn-primary btn-sm" : "btn btn-gray btn-sm"}
            >
              {view.action.label}
            </Link>
          ) : null}
        </div>
      </div>
      <p className="settings-foot">
        小鹅通、YouTube 的视频需要在浏览器里用扩展导入；B 站和抖音的链接可以直接提交。
      </p>
    </div>
  );
}

/**
 * `onChanged`: the password is changed, whether or not this form is still on the page to see it;
 * `onClose`: this form, still on the page, is done with.
 */
function PasswordForm({
  email,
  name,
  onChanged,
  onClose,
}: {
  email: string;
  name: string;
  onChanged: (revoked: boolean) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [revokeOthers, setRevokeOthers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Passwords typed blind are a chore to redo: Esc, the close button and leaving ask first.
  useSheetGuard(current || next || repeat ? "刚填的密码还没有保存。" : null);
  const stillOpen = useStillOpen();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!current) return setError("请输入当前密码");
    if (next.length < 10) return setError("新密码至少 10 个字符");
    const weak = passwordWeakness(next, { email, name });
    if (weak) return setError(`新密码${weak}。换一个更长、没有规律的，比如几个不相关的词连起来。`);
    if (next !== repeat) return setError("两次输入的新密码不一样");
    setBusy(true);
    try {
      const result = await authClient.changePassword({
        currentPassword: current,
        newPassword: next,
        revokeOtherSessions: revokeOthers,
      });
      if (result.error) {
        setError(describeAuthError(result.error, "修改失败，请稍后再试"));
        return;
      }
      onChanged(revokeOthers);
      // Answered after the sheet was closed: whatever is open by now is not this form's to close.
      if (stillOpen()) onClose();
    } catch {
      setError("网络连接失败，请检查网络后重试");
    } finally {
      setBusy(false);
    }
  }

  const clear = () => setError(null);
  return (
    <form className="sheet-form" onSubmit={submit}>
      <fieldset disabled={busy}>
        <input type="text" autoComplete="username" value={email} hidden readOnly />
        <Field label="当前密码" htmlFor={`${id}-current`}>
          <input
            id={`${id}-current`}
            className="input"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => {
              setCurrent(e.target.value);
              clear();
            }}
          />
        </Field>
        <Field label="新密码（至少 10 个字符）" htmlFor={`${id}-next`}>
          <input
            id={`${id}-next`}
            className="input"
            type="password"
            autoComplete="new-password"
            maxLength={200}
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
              clear();
            }}
          />
        </Field>
        <Field label="再输一次新密码" htmlFor={`${id}-repeat`}>
          <input
            id={`${id}-repeat`}
            className="input"
            type="password"
            autoComplete="new-password"
            value={repeat}
            onChange={(e) => {
              setRepeat(e.target.value);
              clear();
            }}
          />
        </Field>
        <Switch label="同时退出其他设备" checked={revokeOthers} onChange={setRevokeOthers} />
        {error ? (
          <p className="note note-error" role="alert">
            <Icon name="error" />
            <span className="note-text">{error}</span>
          </p>
        ) : null}
      </fieldset>
      {/* Outside the fieldset: 取消 has to work while the request is on its way. */}
      <div className="sheet-actions">
        <button type="button" className="btn btn-gray" onClick={onClose}>
          取消
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "修改中…" : "修改密码"}
        </button>
      </div>
    </form>
  );
}

const themes = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
] as const satisfies readonly { value: ThemeChoice; label: string }[];

function ThemeRow() {
  const [theme, pick] = useState(readTheme);
  return (
    <div className="group-row static theme-row">
      <span className="group-icon">
        <Icon name="contrast" />
      </span>
      <span className="group-text">
        <b>外观</b>
      </span>
      <Segmented
        options={themes}
        value={theme}
        onChange={(next) => {
          pick(next);
          setTheme(next);
        }}
        label="外观"
        variant="field"
        className="theme-seg"
      />
    </div>
  );
}

export function AccountSection() {
  const me = useQuery(meQuery).data;
  const [editing, setEditing] = useState(false);
  const [changed, setChanged] = useState(false);

  return (
    <section className="settings-part" aria-label="账号">
      <div className="group">
        <div className="profile">
          <span className="avatar profile-avatar">{initialOf(me)}</span>
          <span className="profile-text">
            <b>{me?.name || me?.email}</b>
            <span>
              {me?.email} · {me?.role === "admin" ? "管理员" : "成员"}
            </span>
          </span>
        </div>
      </div>
      <div className="group">
        <button type="button" className="group-row" onClick={() => setEditing(true)}>
          <span className="group-icon">
            <Icon name="lock" />
          </span>
          <span className="group-text">
            <b>修改密码</b>
          </span>
          {changed ? (
            <span className="group-status" data-on="true">
              刚刚已修改
            </span>
          ) : null}
          <Icon name="chevron_right" className="group-chevron" />
        </button>
      </div>
      <div className="group">
        <ThemeRow />
      </div>
      <p className="settings-foot">外观只记在这个浏览器里，换设备或浏览器要再选一次。</p>

      <Sheet open={editing} title="修改密码" subtitle={me?.email} onClose={() => setEditing(false)}>
        <PasswordForm
          email={me?.email ?? ""}
          name={me?.name ?? ""}
          onChanged={(revoked) => {
            setChanged(true);
            toast.success(revoked ? "密码已修改，其他设备已退出登录。" : "密码已修改。");
          }}
          onClose={() => setEditing(false)}
        />
      </Sheet>
    </section>
  );
}
