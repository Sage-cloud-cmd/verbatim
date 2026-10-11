import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdminUser, Role } from "@verbatim/contract";
import { type PasswordOwner, passwordWeakness } from "@verbatim/core";
import { type FormEvent, useId, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys, meQuery, usersQuery } from "../../api/queries";
import { CopyButton } from "../../components/CopyButton";
import { ErrorNote } from "../../components/common";
import { ConfirmDialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Menu, MenuItem } from "../../components/Menu";
import { Field, Sheet, useSheetGuard, useStillOpen } from "../../components/Sheet";
import { initialOf } from "../../components/TopBar";
import { toast } from "../../components/toast";
import { formatDateTime, truncate } from "../../lib/format";

const adminErrors = {
  conflict: "不能这样做：不能停用或删除自己，也不能让系统里没有管理员",
  forbidden: "只有管理员可以操作",
  not_found: "这个用户已经不在了",
};

/** Why this password cannot be used, in the form's own words; null when it can. */
function passwordProblem(password: string, owner: PasswordOwner): string | null {
  if (password.length < 10) return "密码至少 10 个字符";
  const weak = passwordWeakness(password, owner);
  return weak ? `这个密码${weak}。换一个，或者点「随机生成」。` : null;
}

/** A password that is easy to read aloud: no 0/O, 1/l/I. */
function randomPassword(length = 14): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function PasswordField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label} htmlFor={id}>
      <div className="field-row">
        <input
          id={id}
          className="input mono"
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <button type="button" className="field-button" onClick={() => onChange(randomPassword())}>
          <Icon name="casino" />
          随机生成
        </button>
      </div>
    </Field>
  );
}

/** What to send a new user: where to sign in, with what, and how to set up keys and the extension. */
function inviteMessage(email: string, password: string): string {
  const origin = window.location.origin;
  return [
    "我给你开了 Verbatim 账号，它能把视频变成带时间戳的文字和笔记。",
    `网址：${origin}`,
    `邮箱：${email}`,
    `初始密码：${password}`,
    "登录后在「设置」里改密码，填上你自己的语音识别和 AI Key。",
    `小鹅通、YouTube 的视频要用浏览器扩展：在电脑上用 Chrome 或 Edge 打开 ${origin}/connect/extension，按页面步骤装好就行。`,
  ].join("\n");
}

/** What to send someone whose password was reset: where to sign in and with what. */
function resetMessage(email: string, password: string): string {
  return [
    "你的 Verbatim 密码已经重设。",
    `网址：${window.location.origin}`,
    `邮箱：${email}`,
    `新密码：${password}`,
    "登录后请在「设置 → 账号」里改成你自己的密码。",
  ].join("\n");
}

/**
 * A password on its only showing, inside the message to send to its owner. Until the message has
 * been copied, closing the sheet asks first (`unsaved` says what would be lost); the screen's own
 * button is the person saying they have it.
 */
function PasswordMessage({
  done,
  message,
  warning,
  unsaved,
  onDone,
}: {
  done: string;
  message: string;
  warning: string;
  unsaved: string;
  onDone: () => void;
}) {
  const id = useId();
  const [copied, setCopied] = useState(false);
  useSheetGuard(copied ? null : unsaved);
  return (
    <div className="sheet-form">
      <p className="note note-ok">
        <Icon name="check_circle" />
        <span className="note-text">{done}</span>
      </p>
      <Field label="发给对方的话" htmlFor={`${id}-message`}>
        <textarea
          id={`${id}-message`}
          className="input invite-text"
          readOnly
          rows={8}
          value={message}
          onFocus={(e) => e.currentTarget.select()}
        />
      </Field>
      <p className="note note-warn">
        <Icon name="warning" />
        <span className="note-text">{warning}</span>
      </p>
      <div className="sheet-actions">
        <button type="button" className="btn btn-gray" onClick={onDone}>
          完成
        </button>
        <CopyButton
          text={message}
          label="复制"
          toastText="已复制，发给对方就行"
          className="btn btn-primary"
          onCopied={() => setCopied(true)}
        />
      </div>
    </div>
  );
}

/** Right after creating: the message to send, which is the only place the password shows again. */
function UserCreated({
  email,
  password,
  onDone,
}: {
  email: string;
  password: string;
  onDone: () => void;
}) {
  return (
    <PasswordMessage
      done={`已创建 ${truncate(email, 40)}。`}
      message={inviteMessage(email, password)}
      warning="初始密码只在这里显示这一次，关掉后就看不到了。请现在复制发给对方。"
      unsaved="初始密码只显示这一次，现在还没有复制。"
      onDone={onDone}
    />
  );
}

function CreateUserForm({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const id = useId();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);
  // Three fields typed for someone else are a chore to redo; once created, the next screen guards.
  useSheetGuard(!created && (email || name || password) ? "刚填的内容还没有保存。" : null);
  const stillOpen = useStillOpen();
  const create = useMutation({
    mutationFn: () =>
      api("createUser", { body: { email: email.trim(), name: name.trim(), password } }),
    onSuccess: (user) => {
      void queryClient.invalidateQueries({ queryKey: keys.users });
      if (stillOpen()) return setCreated({ email: user.email, password });
      // Closed while the request was on its way: the account exists, with a password nobody saw.
      toast.error(
        `已创建 ${truncate(user.email, 40)}，但面板已经关了，初始密码没有显示。请在列表里给这个用户「重设密码」。`,
      );
    },
    onError: (e) =>
      setError(
        describeError(e, {
          conflict: "这个邮箱已经有账号了",
          validation_failed:
            "请检查邮箱格式、名字（1 到 50 字）和密码（至少 10 个字符，不能太容易被猜到）",
        }),
      ),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("请检查邮箱格式");
    if (!name.trim()) return setError("请填写名字（1 到 50 字）");
    const problem = passwordProblem(password, { email: email.trim(), name: name.trim() });
    if (problem) return setError(problem);
    create.mutate();
  }
  const edit = (set: (v: string) => void) => (value: string) => {
    set(value);
    setError(null);
  };
  if (created) return <UserCreated {...created} onDone={onDone} />;
  return (
    <form className="sheet-form" onSubmit={submit}>
      <fieldset disabled={create.isPending}>
        <Field label="邮箱" htmlFor={`${id}-email`}>
          <input
            id={`${id}-email`}
            className="input"
            type="email"
            autoComplete="off"
            placeholder="name@example.com"
            value={email}
            onChange={(e) => edit(setEmail)(e.target.value)}
          />
        </Field>
        <Field label="名字" htmlFor={`${id}-name`}>
          <input
            id={`${id}-name`}
            className="input"
            maxLength={50}
            placeholder="对方在 Verbatim 里显示的名字"
            value={name}
            onChange={(e) => edit(setName)(e.target.value)}
          />
        </Field>
        <PasswordField
          id={`${id}-password`}
          label="初始密码（至少 10 个字符）"
          value={password}
          onChange={edit(setPassword)}
        />
        {error ? (
          <p className="note note-error" role="alert">
            <Icon name="error" />
            <span className="note-text">{error}</span>
          </p>
        ) : null}
      </fieldset>
      {/* Outside the fieldset: 取消 has to work while the request is on its way. */}
      <div className="sheet-actions">
        <button type="button" className="btn btn-gray" onClick={onDone}>
          取消
        </button>
        <button type="submit" className="btn btn-primary" disabled={create.isPending}>
          {create.isPending ? "创建中…" : "新建用户"}
        </button>
      </div>
    </form>
  );
}

function ResetPasswordForm({ user, onDone }: { user: AdminUser; onDone: () => void }) {
  const id = useId();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** The password the server holds now, once the reset has gone through. */
  const [saved, setSaved] = useState<string | null>(null);
  const stillOpen = useStillOpen();
  const reset = useMutation({
    mutationFn: (next: string) =>
      api("setUserPassword", { params: { id: user.id }, body: { password: next } }),
    onSuccess: (_, next) => {
      // The sheet stays: this is the only place the new password can still be read and copied.
      if (stillOpen()) return setSaved(next);
      // Closed while the request was on its way: the password did change, and nobody saw it.
      toast.error(
        `${truncate(user.email, 40)} 的密码已经重设，但面板已经关了，新密码没有显示。请再重设一次。`,
      );
    },
    onError: (e) =>
      setError(
        describeError(e, {
          ...adminErrors,
          validation_failed: "密码至少 10 个字符，不能太容易被猜到",
        }),
      ),
  });
  if (saved !== null)
    return (
      <PasswordMessage
        done={`已重设 ${truncate(user.email, 40)} 的密码，对方要用新密码重新登录。`}
        message={resetMessage(user.email, saved)}
        warning="新密码只在这里显示这一次，关掉后就看不到了。请现在复制发给对方。"
        unsaved="新密码只显示这一次，现在还没有复制。"
        onDone={onDone}
      />
    );
  return (
    <form
      className="sheet-form"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        const problem = passwordProblem(password, user);
        if (problem) return setError(problem);
        reset.mutate(password);
      }}
    >
      <fieldset disabled={reset.isPending}>
        <PasswordField
          id={`${id}-password`}
          label="新密码（至少 10 个字符）"
          value={password}
          onChange={(v) => {
            setPassword(v);
            setError(null);
          }}
        />
        {error ? (
          <p className="note note-error" role="alert">
            <Icon name="error" />
            <span className="note-text">{error}</span>
          </p>
        ) : null}
      </fieldset>
      {/* Outside the fieldset: 取消 has to work while the request is on its way. */}
      <div className="sheet-actions">
        <button type="button" className="btn btn-gray" onClick={onDone}>
          取消
        </button>
        <button type="submit" className="btn btn-primary" disabled={reset.isPending}>
          {reset.isPending ? "保存中…" : "重设密码"}
        </button>
      </div>
    </form>
  );
}

function UserRow({
  user,
  hue,
  isMe,
  onResetPassword,
  onDelete,
}: {
  user: AdminUser;
  hue: number;
  isMe: boolean;
  onResetPassword: () => void;
  onDelete: () => void;
}) {
  const queryClient = useQueryClient();
  const menuId = useId();
  const moreRef = useRef<HTMLButtonElement>(null);
  /** Disabling signs the person out everywhere, so it is asked about first. */
  const [confirmDisable, setConfirmDisable] = useState(false);
  const update = useMutation({
    mutationFn: (body: { role?: Role; disabled?: boolean }) =>
      api("updateUser", { params: { id: user.id }, body }),
    onSuccess: (next, body) => {
      queryClient.setQueryData(keys.users, (old: { users: AdminUser[] } | undefined) =>
        old ? { users: old.users.map((u) => (u.id === next.id ? next : u)) } : old,
      );
      // Who may see 管理 hangs on the role: the navigation asks again who this person is.
      if (body.role) void queryClient.invalidateQueries({ queryKey: keys.me });
    },
    onSettled: () => setConfirmDisable(false),
    onError: (e) => {
      toast.error(describeError(e, adminErrors));
      void queryClient.invalidateQueries({ queryKey: keys.users });
    },
  });
  const created = formatDateTime(user.createdAt);
  const state = (
    <span className="user-state" data-off={user.disabled}>
      {user.disabled ? "已停用" : "正常"}
    </span>
  );
  const role = <span className="user-role">{user.role === "admin" ? "管理员" : "成员"}</span>;

  return (
    <div className="user" data-off={user.disabled}>
      <div className="user-who">
        <span className="avatar user-avatar" data-hue={hue}>
          {initialOf(user)}
        </span>
        <span className="user-names">
          <b>
            <span className="user-name" title={user.name}>
              {user.name}
            </span>
            {isMe ? <span className="user-me">（你）</span> : null}
          </b>
          <span className="ellipsis" title={user.email}>
            {user.email}
          </span>
        </span>
      </div>
      <div className="user-cells">
        {state}
        {role}
        <span className="user-created tabular">
          <span className="only-narrow">创建于 </span>
          {created}
        </span>
      </div>
      <button
        ref={moreRef}
        type="button"
        className="user-more"
        popoverTarget={menuId}
        aria-label={`操作：${user.email}`}
        title="操作"
        disabled={update.isPending}
      >
        <Icon name="more_horiz" />
      </button>
      <Menu id={menuId} anchor={moreRef} className="user-menu">
        <span className="menu-label user-menu-email" title={user.email}>
          {user.email}
        </span>
        {/* Giving up your own admin role would lock you out of this page on the spot. */}
        <MenuItem
          icon={user.role === "admin" ? "person" : "shield_person"}
          disabled={isMe && user.role === "admin"}
          onSelect={() => update.mutate({ role: user.role === "admin" ? "member" : "admin" })}
        >
          <span className="menu-item-text">
            {user.role === "admin" ? "改为成员" : "设为管理员"}
            {isMe && user.role === "admin" ? <small>不能把自己改为成员</small> : null}
          </span>
        </MenuItem>
        <MenuItem
          icon={user.disabled ? "check_circle" : "block"}
          disabled={isMe && !user.disabled}
          onSelect={() =>
            user.disabled ? update.mutate({ disabled: false }) : setConfirmDisable(true)
          }
        >
          <span className="menu-item-text">
            {user.disabled ? "启用" : "停用"}
            {isMe && !user.disabled ? <small>不能停用自己</small> : null}
          </span>
        </MenuItem>
        {/* Resetting your own password here would sign you out with a password nobody kept. */}
        <MenuItem icon="key" disabled={isMe} onSelect={onResetPassword}>
          <span className="menu-item-text">
            重设密码
            {isMe ? <small>改自己的密码请到 设置 → 账号</small> : null}
          </span>
        </MenuItem>
        <span className="menu-sep" />
        <MenuItem icon="delete" danger disabled={isMe} onSelect={onDelete}>
          <span className="menu-item-text">
            删除
            {isMe ? <small>不能删除自己</small> : null}
          </span>
        </MenuItem>
      </Menu>
      <ConfirmDialog
        open={confirmDisable}
        title="停用这个用户？"
        body={
          <>
            <span className="ellipsis dialog-subject" title={user.email}>
              {user.email}
            </span>
            他会立刻在所有设备上被退出登录，之后不能再登录。视频和笔记都保留，随时可以重新启用。
          </>
        }
        confirmLabel="停用"
        busy={update.isPending}
        onConfirm={() => update.mutate({ disabled: true })}
        onClose={() => setConfirmDisable(false)}
      />
    </div>
  );
}

export function UsersAdmin() {
  const queryClient = useQueryClient();
  const me = useQuery(meQuery).data;
  const users = useQuery(usersQuery);
  const [creating, setCreating] = useState(false);
  const [resetting, setResetting] = useState<AdminUser | null>(null);
  const [deleting, setDeleting] = useState<AdminUser | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api("deleteUser", { params: { id } }),
    onSuccess: () => {
      toast.success("用户已删除");
      setDeleting(null);
      void queryClient.invalidateQueries({ queryKey: keys.users });
    },
    onError: (e) => {
      setDeleting(null);
      toast.error(describeError(e, adminErrors));
    },
  });
  const list = users.data?.users ?? [];

  return (
    <>
      <header className="admin-head">
        <div>
          <h1>管理</h1>
          {users.data ? <span className="tabular">{list.length} 位用户</span> : null}
        </div>
        <button
          type="button"
          className="btn btn-primary admin-new"
          onClick={() => setCreating(true)}
        >
          <Icon name="person_add" />
          新建用户
        </button>
      </header>
      <p className="admin-hint">
        不开放注册。建好后会给你一段可以直接发给对方的话：网址、邮箱、初始密码和装扩展的方法。
      </p>

      {users.isError ? (
        <ErrorNote
          message={describeError(users.error, adminErrors)}
          onRetry={() => void users.refetch()}
        />
      ) : null}

      <div className="users">
        <div className="users-head" aria-hidden="true">
          <span>用户</span>
          <span>角色</span>
          <span>状态</span>
          <span>创建于</span>
          <span />
        </div>
        {users.isPending ? <p className="users-empty">加载中…</p> : null}
        {list.map((u, i) => (
          <UserRow
            key={u.id}
            user={u}
            hue={i % 6}
            isMe={u.id === me?.id}
            onResetPassword={() => setResetting(u)}
            onDelete={() => setDeleting(u)}
          />
        ))}
      </div>

      <Sheet
        open={creating}
        title="新建用户"
        subtitle="建好后会给你一段可以直接发给对方的话。"
        onClose={() => setCreating(false)}
      >
        <CreateUserForm onDone={() => setCreating(false)} />
      </Sheet>
      <Sheet
        open={resetting !== null}
        title="重设密码"
        subtitle={
          <>
            <span className="ellipsis sheet-subject" title={resetting?.email}>
              {resetting?.email}
            </span>
            保存后把新密码告诉对方，对方登录后可以自己改。
          </>
        }
        onClose={() => setResetting(null)}
      >
        {resetting ? (
          <ResetPasswordForm user={resetting} onDone={() => setResetting(null)} />
        ) : null}
      </Sheet>
      <ConfirmDialog
        open={deleting !== null}
        title="删除这个用户？"
        body={
          <>
            <span className="ellipsis dialog-subject" title={deleting?.email}>
              {deleting?.email}
            </span>
            会同时删除他的全部视频、笔记、令牌和服务商设置，不能恢复。只是暂时不让他用的话，请选择「停用」。
          </>
        }
        confirmLabel="永久删除"
        severe
        busy={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}
