import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdminUser, Role } from "@verbatim/contract";
import { type FormEvent, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys, meQuery, usersQuery } from "../../api/queries";
import { ErrorNote, Loading, Pill } from "../../components/common";
import { ConfirmDialog, Dialog } from "../../components/Dialog";
import { toast } from "../../components/toast";
import { formatDateTime } from "../../lib/format";

const adminErrors = {
  conflict: "不能这样做：不能停用或删除自己，也不能让系统里没有管理员",
  forbidden: "只有管理员可以操作",
  not_found: "这个用户已经不在了",
};

function CreateUser() {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () =>
      api("createUser", { body: { email: email.trim(), name: name.trim(), password } }),
    onSuccess: (user) => {
      toast.success(`已创建 ${user.email}，请把密码告诉对方`);
      setEmail("");
      setName("");
      setPassword("");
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
    if (password.length < 10) {
      setError("密码至少 10 个字符");
      return;
    }
    create.mutate();
  }
  return (
    <form className="card inline-form" onSubmit={submit} aria-label="新建用户">
      <fieldset disabled={create.isPending}>
        <label className="field">
          <span>邮箱</span>
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="field">
          <span>名字</span>
          <input required maxLength={50} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>初始密码</span>
          <input
            type="text"
            autoComplete="off"
            required
            minLength={10}
            maxLength={200}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <button type="submit" className="primary">
          {create.isPending ? "创建中…" : "新建用户"}
        </button>
      </fieldset>
      {error ? (
        <p className="note note-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function PasswordDialog({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const reset = useMutation({
    mutationFn: (id: string) => api("setUserPassword", { params: { id }, body: { password } }),
    onSuccess: () => {
      toast.success("密码已重设，请把新密码告诉对方");
      setPassword("");
      onClose();
    },
    onError: (e) =>
      setError(describeError(e, { ...adminErrors, validation_failed: "密码至少 10 个字符" })),
  });
  return (
    <Dialog open={user !== null} title={`重设 ${user?.email ?? ""} 的密码`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          if (password.length < 10) {
            setError("密码至少 10 个字符");
            return;
          }
          if (user) reset.mutate(user.id);
        }}
      >
        <label className="field">
          <span>新密码（至少 10 个字符）</span>
          <input
            type="text"
            autoComplete="off"
            minLength={10}
            maxLength={200}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error ? (
          <p className="note note-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary" disabled={reset.isPending}>
            {reset.isPending ? "保存中…" : "重设密码"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function UserRow({
  user,
  isMe,
  onResetPassword,
  onDelete,
}: {
  user: AdminUser;
  isMe: boolean;
  onResetPassword: () => void;
  onDelete: () => void;
}) {
  const queryClient = useQueryClient();
  const update = useMutation({
    mutationFn: (body: { role?: Role; disabled?: boolean }) =>
      api("updateUser", { params: { id: user.id }, body }),
    onSuccess: (next) => {
      queryClient.setQueryData(keys.users, (old: { users: AdminUser[] } | undefined) =>
        old ? { users: old.users.map((u) => (u.id === next.id ? next : u)) } : old,
      );
    },
    onError: (e) => {
      toast.error(describeError(e, adminErrors));
      void queryClient.invalidateQueries({ queryKey: keys.users });
    },
  });
  return (
    <tr className={user.disabled ? "disabled-row" : undefined}>
      <td data-label="邮箱">
        {user.email}
        {isMe ? <span className="muted small-text">（你）</span> : null}
      </td>
      <td data-label="名字">{user.name}</td>
      <td data-label="角色">
        <select
          aria-label={`${user.email} 的角色`}
          value={user.role}
          disabled={update.isPending}
          onChange={(e) => update.mutate({ role: e.target.value as Role })}
        >
          <option value="member">成员</option>
          <option value="admin">管理员</option>
        </select>
      </td>
      <td data-label="状态">
        <Pill tone={user.disabled ? "error" : "ok"}>{user.disabled ? "已停用" : "正常"}</Pill>
      </td>
      <td data-label="创建于">{formatDateTime(user.createdAt)}</td>
      <td data-label="操作" className="actions-cell">
        <div className="row-actions">
          <button
            type="button"
            className="small"
            disabled={update.isPending || (isMe && !user.disabled)}
            title={isMe ? "不能停用自己" : undefined}
            onClick={() => update.mutate({ disabled: !user.disabled })}
          >
            {user.disabled ? "启用" : "停用"}
          </button>
          <button type="button" className="small" onClick={onResetPassword}>
            重设密码
          </button>
          <button
            type="button"
            className="small danger-text"
            disabled={isMe}
            title={isMe ? "不能删除自己" : undefined}
            onClick={onDelete}
          >
            删除
          </button>
        </div>
      </td>
    </tr>
  );
}

export function UsersAdmin() {
  const queryClient = useQueryClient();
  const me = useQuery(meQuery).data;
  const users = useQuery(usersQuery);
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

  return (
    <>
      <h2>新建用户</h2>
      <p className="muted">
        不开放注册。建好后把邮箱和初始密码告诉对方，对方登录后可以自己改密码。
      </p>
      <CreateUser />
      <h2>用户</h2>
      {users.isPending ? <Loading /> : null}
      {users.isError ? (
        <ErrorNote
          message={describeError(users.error, adminErrors)}
          onRetry={() => void users.refetch()}
        />
      ) : null}
      {users.data ? (
        <table className="users-table">
          <thead>
            <tr>
              <th>邮箱</th>
              <th>名字</th>
              <th>角色</th>
              <th>状态</th>
              <th>创建于</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {users.data.users.map((u) => (
              <UserRow
                key={u.id}
                user={u}
                isMe={u.id === me?.id}
                onResetPassword={() => setResetting(u)}
                onDelete={() => setDeleting(u)}
              />
            ))}
          </tbody>
        </table>
      ) : null}
      <PasswordDialog user={resetting} onClose={() => setResetting(null)} />
      <ConfirmDialog
        open={deleting !== null}
        title={`删除用户 ${deleting?.email ?? ""}？`}
        body={
          <p>
            会同时删除他的全部视频、笔记、令牌和服务商设置，不能恢复。只是暂时不让他用的话，请选择「停用」。
          </p>
        }
        confirmLabel="永久删除"
        busy={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}
