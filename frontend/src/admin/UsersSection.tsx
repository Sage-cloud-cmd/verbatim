/**
 * 账号管理。
 *
 * 排序是固定的：待审核 → 已启用 → 已停用 → 已拒绝（见 adminState.sortUsers）。
 * 站长打开这一页的第一目的是处理申请，它必须在最上面，不受当前筛选影响。
 *
 * 临时密码的生命周期全部在这里：
 *   · 只活在 `temporary` 这一个 state 里；
 *   · **不**写 localStorage / sessionStorage / cookie / URL；
 *   · 任何一次重新拉取（手动刷新、别的写操作）都会 `setTemporary(null)`，
 *     所以它不会跨过一次刷新活下来（老后台也是这个语义，这里把它钉死）。
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";

import { deleteUsers, type AdminUser } from "../api/admin";
import { Dialog } from "../components/Dialog";
import { Button } from "../components/Button";
import { Skeleton } from "../components/Skeleton";
import { SearchIcon } from "../design/icons";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import {
  bulkDeletableUsers,
  selectedBulkUsers,
  countByStatus,
  filterUsers,
  USERS_TITLE_ID,
  USER_FILTERS,
  type UserFilter,
} from "./adminState";
import { UserRow } from "./UserRow";
import { invalidateAfterAccountAction, useUsers } from "./useAdminData";
import styles from "./admin.module.css";

export function UsersSection({ currentUserId }: { currentUserId: string | null }) {
  const client = useQueryClient();
  const users = useUsers();
  const [filter, setFilter] = useState<UserFilter>("all");
  const [search, setSearch] = useState("");
  const [temporary, setTemporary] = useState<{ userId: string; value: string } | null>(null);

  /** 写操作成功之后：临时密码作废 + 四张表重取。 */
  const onMutated = useCallback(() => {
    setTemporary(null);
    invalidateAfterAccountAction(client);
  }, [client]);

  const refresh = useAsyncAction(
    async () => {
      // 手动刷新同样把一次性明文清掉——它不该跨过一次重新拉取活下来。
      setTemporary(null);
      await users.refetch();
    },
    { successMessage: "账号列表已刷新" },
  );

  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<Record<string, string>>({});
  const [targets, setTargets] = useState<AdminUser[] | null>(null);
  const batchButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const remove = useAsyncAction(async () => {
    if (!targets?.length) throw new Error("请先选择账号");
    return deleteUsers(targets.map(({id, status}) => ({id, status})));
  }, {
    successMessage: result => `已删除 ${result.deleted_count} 个账号${result.cleanup_failed ? `；${result.cleanup_failed} 个文件清理失败，请检查服务器` : ""}`,
    onSuccess: () => { setTargets(null); setSelection({}); setSelecting(false); onMutated(); },
  });
  const all = users.data ?? [];
  const rows = filterUsers(all, filter, search);
  const eligible = bulkDeletableUsers(rows, currentUserId);
  const selected = selectedBulkUsers(rows, selection, currentUserId);

  return (
    <section className={styles.stack} aria-label="账号管理">
      <div className={styles.sectionHead}>
        {/* tabIndex={-1}：删掉一个账号之后那一行连同按钮一起消失，
            焦点还给这个标题（见 UserRow 里的 focusAfterAction）。 */}
        <h2 className={styles.sectionTitle} id={USERS_TITLE_ID} tabIndex={-1}>
          账号管理
        </h2>
        <span className={cx(styles.sectionNote, "mono")}>
          共 {all.length} 个账号
        </span>
        <div className={styles.grow} />
        <Button ref={batchButton} variant="secondary" size="sm" onClick={() => {
          setSelecting(!selecting); setSelection({}); setTemporary(null);
        }}>{selecting ? "取消批量" : "批量管理"}</Button>
        <Button variant="secondary" size="sm" {...refresh.buttonProps} loadingLabel="刷新中…">
          刷新
        </Button>
      </div>

      {/* 筛选是**开关**不是导航，所以用 aria-pressed 而不是 tab 角色：
          换一个筛选不会换一屏内容，只是把同一份列表挡掉一部分。 */}
      <div className={styles.filters} role="group" aria-label="按状态筛选">
        {USER_FILTERS.map((item) => {
          const count =
            item.value === "all" ? all.length : countByStatus(all, item.value);
          return (
            <button
              key={item.value}
              type="button"
              className={cx(styles.filter, filter === item.value && styles.filterActive)}
              data-press="lift"
              aria-pressed={filter === item.value}
              onClick={() => { setFilter(item.value); setSelection({}); }}
            >
              {item.label} <em className="mono">{count}</em>
            </button>
          );
        })}

        <div className={styles.search}>
          <SearchIcon size={15} />
          <input
            className={styles.searchInput}
            type="search"
            value={search}
            aria-label="按邮箱搜索账号"
            placeholder="搜索邮箱"
            autoComplete="off"
            onChange={(event) => { setSearch(event.target.value); setSelection({}); }}
          />
        </div>
      </div>

      {selecting ? <div className={styles.bulkBar}>
        <label className={styles.bulkSelect}><input type="checkbox"
          checked={eligible.length > 0 && selected.length === eligible.length}
          disabled={!eligible.length}
          onChange={event => setSelection(event.target.checked ? Object.fromEntries(eligible.map(user => [user.id, user.status])) : {})} />
          全选当前结果</label>
        <span className={styles.sectionNote}>管理员与有进行中任务的账号不可选</span>
        <div className={styles.grow} />
        <Button variant="danger" size="sm" disabled={!selected.length} onClick={() => { remove.reset(); setTargets([...selected]); }}>
          删除所选（{selected.length}）</Button>
      </div> : null}
      <Dialog open={targets !== null} onOpenChange={open => { if (!open && !remove.pending) setTargets(null); }}
        title={`删除 ${targets?.length ?? 0} 个账号`} description="这些账号及其任务、转录与导出文件将被永久删除，所有设备会登出。"
        returnFocusRef={batchButton} dismissible={false} onOpenAutoFocus={event => { event.preventDefault(); cancelButton.current?.focus(); }}
        footer={<><Button ref={cancelButton} variant="secondary" disabled={remove.pending} onClick={() => setTargets(null)}>取消</Button>
          <Button variant="danger" {...remove.buttonProps} loadingLabel="删除中…">确认永久删除</Button></>}>
        <p>共涉及 {targets?.reduce((sum, user) => sum + user.usage.task_count, 0) ?? 0} 个任务。请核对账号：</p>
        <ul className={styles.bulkPreview}>{targets?.map(user => <li key={user.id}>{user.email}</li>)}</ul>
        {remove.error ? <p className={styles.inlineError}>{remove.error instanceof Error ? remove.error.message : "删除失败"}</p> : null}
      </Dialog>
      {users.isPending ? (
        <div className={styles.loading} aria-busy="true">
          <Skeleton height={92} />
          <Skeleton height={92} />
          <Skeleton height={92} />
        </div>
      ) : users.isError ? (
        <p className={styles.inlineError}>
          {users.error instanceof Error ? users.error.message : "无法读取账号列表"}
        </p>
      ) : rows.length === 0 ? (
        <p className={styles.empty}>
          {all.length === 0
            ? "还没有任何账号。"
            : "没有符合当前筛选的账号。换一个状态或清空搜索词试试。"}
        </p>
      ) : (
        <ul className={styles.rows}>
          {rows.map((user) => (
            <UserRow
              key={user.id}
              user={user}
              selection={selecting ? {
                checked: selected.some(item => item.id === user.id),
                disabled: !eligible.some(item => item.id === user.id),
                onChange: checked => setSelection(current => {
                  const next = {...current};
                  if (checked) next[user.id] = user.status; else delete next[user.id];
                  return next;
                }),
              } : undefined}
              currentUserId={currentUserId}
              temporaryPassword={temporary?.userId === user.id ? temporary.value : null}
              onTemporaryPassword={(userId, value) => {
                setTemporary({ userId, value });
                // 重置密码同样要刷新账号（must_change_password 变了）与操作记录，
                // 但不能走 onMutated——那会把刚拿到的明文一起清掉。
                invalidateAfterAccountAction(client);
              }}
              onDismissTemporaryPassword={() => setTemporary(null)}
              onMutated={onMutated}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
