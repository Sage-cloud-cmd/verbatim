import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdminUser, Role } from "@verbatim/contract";
import { type FormEvent, useId, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { adminDeeptutorQuery, keys, meQuery, usersQuery } from "../../api/queries";
import { CopyButton } from "../../components/CopyButton";
import { ErrorNote } from "../../components/common";
import { ConfirmDialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Menu, MenuItem } from "../../components/Menu";
import { Field, Sheet } from "../../components/Sheet";
import { initialOf } from "../../components/TopBar";
import { toast } from "../../components/toast";
import { formatDateTime, truncate } from "../../lib/format";
import { InviteFriends } from "./Invites";

const adminErrors = {
  conflict: "不能这样做：不能停用或删除自己，也不能让系统里没有管理员",
  forbidden: "只有管理员可以操作",
  not_found: "这个用户已经不在了",
};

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
    `抖音、小鹅通、YouTube 的视频要用浏览器扩展：在电脑上用 Chrome 或 Edge 打开 ${origin}/connect/extension，按页面步骤装好就行。`,
  ].join("\n");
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
  const id = useId();
  const message = inviteMessage(email, password);
  return (
    <div className="sheet-form">
      <p className="note note-ok">
        <Icon name="check_circle" />
        <span className="note-text">已创建 {truncate(email, 40)}。</span>
      </p>
      <Field label="发给对方的话" htmlFor={`${id}-invite`}>
        <textarea
          id={`${id}-invite`}
          className="input invite-text"
          readOnly
          rows={8}
          value={message}
          onFocus={(e) => e.currentTarget.select()}
        />
      </Field>
      <p className="note note-warn">
        <Icon name="warning" />
        <span className="note-text">
          初始密码只在这里显示这一次，关掉后就看不到了。请现在复制发给对方。
        </span>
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
        />
      </div>
    </div>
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
  const create = useMutation({
    mutationFn: () =>
      api("createUser", { body: { email: email.trim(), name: name.trim(), password } }),
    onSuccess: (user) => {
      setCreated({ email: user.email, password });
      void queryClient.invalidateQueries({ queryKey: keys.users });
    },
    onError: (e) =>
      setError(
        describeError(e, {
          conflict: "这个邮箱已经有账号了",
          validation_failed: "请检查邮箱格式、名字（1 到 50 字）和密码（至少 10 个字符）",
        }),
      ),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("请检查邮箱格式");
    if (!name.trim()) return setError("请填写名字（1 到 50 字）");
    if (password.length < 10) return setError("密码至少 10 个字符");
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
        <div className="sheet-actions">
          <button type="button" className="btn btn-gray" onClick={onDone}>
            取消
          </button>
          <button type="submit" className="btn btn-primary">
            {create.isPending ? "创建中…" : "创建账号"}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function ResetPasswordForm({ user, onDone }: { user: AdminUser; onDone: () => void }) {
  const id = useId();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const reset = useMutation({
    mutationFn: () => api("setUserPassword", { params: { id: user.id }, body: { password } }),
    onSuccess: () => {
      toast.success("密码已重设，请把新密码告诉对方");
      onDone();
    },
    onError: (e) =>
      setError(describeError(e, { ...adminErrors, validation_failed: "密码至少 10 个字符" })),
  });
  return (
    <form
      className="sheet-form"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        if (password.length < 10) return setError("密码至少 10 个字符");
        reset.mutate();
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
        <div className="sheet-actions">
          <button type="button" className="btn btn-gray" onClick={onDone}>
            取消
          </button>
          <button type="submit" className="btn btn-primary">
            {reset.isPending ? "保存中…" : "重设密码"}
          </button>
        </div>
      </fieldset>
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
  const put = (next: AdminUser) =>
    queryClient.setQueryData(keys.users, (old: { users: AdminUser[] } | undefined) =>
      old ? { users: old.users.map((u) => (u.id === next.id ? next : u)) } : old,
    );
  const update = useMutation({
    mutationFn: (body: { role?: Role; disabled?: boolean }) =>
      api("updateUser", { params: { id: user.id }, body }),
    onSuccess: put,
    onError: (e) => {
      toast.error(describeError(e, adminErrors));
      void queryClient.invalidateQueries({ queryKey: keys.users });
    },
  });
  // Offered only where the server feeds a DeepTutor: a new password, the models, a new token.
  const deeptutor = useQuery(adminDeeptutorQuery).data?.enabled === true;
  const repair = useMutation({
    mutationFn: () => api("repairUserDeepTutor", { params: { id: user.id } }),
    onSuccess: (next) => {
      put(next);
      toast.success(`${truncate(next.name, 20)} 的 DeepTutor 账号已重新配置`);
    },
    // Why it failed is the server's own sentence; the row's state changed either way.
    onError: (e) => {
      toast.error(describeError(e, adminErrors));
      void queryClient.invalidateQueries({ queryKey: keys.users });
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: keys.adminDeeptutor }),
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
            {user.deeptutor !== "none" ? (
              <span
                className="user-dt"
                data-failed={user.deeptutor === "failed"}
                role="img"
                aria-label={user.deeptutor === "failed" ? "DeepTutor 没配好" : "DeepTutor 已配好"}
                title={user.deeptutor === "failed" ? "DeepTutor 没配好" : "DeepTutor 已配好"}
              >
                <Icon name="school" />
              </span>
            ) : null}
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
        disabled={update.isPending || repair.isPending}
      >
        {repair.isPending ? <span className="spinner small" /> : <Icon name="more_horiz" />}
      </button>
      <Menu id={menuId} anchor={moreRef} className="user-menu">
        <span className="menu-label user-menu-email" title={user.email}>
          {user.email}
        </span>
        <MenuItem
          icon={user.role === "admin" ? "person" : "shield_person"}
          onSelect={() => update.mutate({ role: user.role === "admin" ? "member" : "admin" })}
        >
          {user.role === "admin" ? "改为成员" : "设为管理员"}
        </MenuItem>
        <MenuItem
          icon={user.disabled ? "check_circle" : "block"}
          disabled={isMe && !user.disabled}
          onSelect={() => update.mutate({ disabled: !user.disabled })}
        >
          <span className="menu-item-text">
            {user.disabled ? "启用" : "停用"}
            {isMe && !user.disabled ? <small>不能停用自己</small> : null}
          </span>
        </MenuItem>
        <MenuItem icon="key" onSelect={onResetPassword}>
          重设密码
        </MenuItem>
        {deeptutor ? (
          <MenuItem icon="school" onSelect={() => repair.mutate()}>
            <span className="menu-item-text">
              重新配置 DeepTutor
              {user.deeptutor === "failed" ? <small>上次没配好</small> : null}
            </span>
          </MenuItem>
        ) : null}
        <span className="menu-sep" />
        <MenuItem icon="delete" danger disabled={isMe} onSelect={onDelete}>
          <span className="menu-item-text">
            删除
            {isMe ? <small>不能删除自己</small> : null}
          </span>
        </MenuItem>
      </Menu>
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
        <InviteFriends />
      </header>
      <p className="admin-hint">
        把邀请链接发到群里，朋友打开后填名字、邮箱、设个密码就能用。也可以
        <button type="button" className="admin-manual" onClick={() => setCreating(true)}>
          手动建账号
        </button>
        ，再把初始密码告诉对方。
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
        title="手动建账号"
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
