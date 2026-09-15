/**
 * 一个账号一张纸。
 *
 * 这里是本次重建要修的那个并发缺陷的现场。老 `admin.js` 的 `runUserAction` 与
 * `resetPassword` 都没有任何在飞行中的闸：
 *   · 连点「批准」5 次 → 真的发出 5 个 PATCH；
 *   · 连点「重置密码」2 次 → 生成**两个**临时密码，先发的那个当场作废，
 *     而站长手里抄走的往往正是先发的那个，于是对方拿着一个死密码登不进来；
 *   · 「删除账号」的行内二次确认可以被**一次快速双击**凑齐，
 *     一个手势就把某个人的全部任务、媒体与导出文件删干净了。
 *
 * 对应的三条纪律，本文件里一处都不许破：
 *   1. 每一个会写库的按钮都必须来自 `useAsyncAction`（ref 互斥闸，
 *      同一帧内连发也挡得住）或 `ConfirmAction`（内部就是它）；
 *   2. 破坏性操作（重置密码 / 强制下线 / 删除账号）走 `ConfirmAction`；
 *   3. 那三个确认都带 `armDwellMs`：布防之后的 400ms 内不接受确认点击，
 *      双击的第二下会被吃掉——确认因此不能在同一个手势里完成。
 *
 * 临时密码只活在 React state 里：不写 localStorage / sessionStorage / cookie，
 * 不进 URL，不打日志，任何一次重新拉取账号列表都会把它清掉。
 *
 * 另外两条这一轮加进来的纪律：
 *   4. **写操作成功后焦点必须落在一个还活着的锚点上**。按下的那颗按钮往往就是
 *      这次操作要消灭的东西（批准之后「批准」没了、删除之后整行没了），
 *      不接管的话焦点掉回 `<body>`，键盘用户要从页首重新 Tab 一遍。
 *   5. **能撤的操作必须给撤销**。停用 / 恢复启用是一次 PATCH 就能还原的，
 *      toast 上直接给一颗；批准 / 拒绝还原不了（服务端不接受把状态改回
 *      待审核），那就一颗都不给——见 adminState.undoStatusFor。
 */
import { ChangePasswordDialog } from "../dialogs/ChangePasswordDialog";
import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { AccountStatus, AdminUser } from "../api/admin";
import {
  cleanupUserTasks,
  deleteUser,
  resetUserPassword,
  revokeUserSessions,
  setUserRetention,
  setUserStatus,
} from "../api/admin";
import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "../components/DropdownMenu";
import { useToast } from "../components/Toast";
import { MoreIcon } from "../design/icons";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import { focusWhenExposed } from "../lib/focus";
import { formatBytes } from "../workbench/format";
import {
  applyUserStatus,
  availableActions,
  relativeTime,
  undoStatusFor,
  USERS_TITLE_ID,
} from "./adminState";
import { AccountBadge } from "./AccountBadge";
import { USERS_KEY } from "./useAdminData";
import styles from "./admin.module.css";

/**
 * 布防之后多久才接受「确认」。
 *
 * 比常见的双击间隔（60–150ms）大一截，又短到不会让人觉得按钮坏了。
 * 这个值存在的唯一理由：不让一次双击同时充当布防与确认。
 */
const ARM_DWELL_MS = 400;

/** 破坏性操作从菜单里选进来之后，行内呈现的那一个确认。 */
type PendingConfirm = "reset" | "revoke" | "delete" | null;

export interface UserRowProps {
  selection?: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void } | undefined;
  user: AdminUser;
  currentUserId: string | null;
  /** 这一行刚刚被重置出来的临时密码。只有一个账号会有值。 */
  temporaryPassword: string | null;
  /** 重置成功时把明文交给上层（上层只放进 state，不落任何存储）。 */
  onTemporaryPassword: (userId: string, value: string) => void;
  /** 收起那条一次性提示。 */
  onDismissTemporaryPassword: () => void;
  /** 任何一次写操作成功之后：清掉临时密码、重取账号 / 概览 / 记录 / 名额。 */
  onMutated: () => void;
}

export function UserRow({
  user,
  selection,
  currentUserId,
  temporaryPassword,
  onTemporaryPassword,
  onDismissTemporaryPassword,
  onMutated,
}: UserRowProps) {
  const [passwordOpen, setPasswordOpen] = useState(false);
  const toast = useToast();
  const client = useQueryClient();
  const [pending, setPending] = useState<PendingConfirm>(null);
  const can = availableActions(user, currentUserId);
  const isSelf = currentUserId !== null && user.id === currentUserId;
  const usage = user.usage;

  /** 这一行的焦点锚点：邮箱那一行。它在任何一次状态变化之后都还在。 */
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  /** 临时密码那一块的「复制」。重置密码之后唯一值得站长立刻按的东西。 */
  const copyRef = useRef<HTMLButtonElement | null>(null);

  /**
   * 把焦点交还给一个「操作完成之后仍然存在」的元素。
   *
   * 为什么不是同步 focus()：目标要么还没渲染出来（临时密码那块是这次操作
   * **产生**的），要么正好在这一帧被换掉（行状态一变，按钮组整组重渲染）。
   * focusWhenExposed 按帧盯着，等元素真的在、且没被 aria-hidden 盖住再落焦点，
   * 500ms 还等不到就放弃——不和用户抢。
   */
  const focusAfterAction = useCallback((getNode: () => HTMLElement | null) => {
    focusWhenExposed(getNode);
  }, []);
  const focusRow = useCallback(() => {
    focusAfterAction(() => anchorRef.current);
  }, [focusAfterAction]);

  /**
   * 可撤销的状态变更：一句结果 + 一颗「撤销」。
   *
   * 撤销自己也走 `undo.run()`（同一把互斥闸），所以连点撤销只会发一个 PATCH。
   */
  const undo = useAsyncAction(
    async (status: AccountStatus) => setUserStatus(user.id, status),
    {
      successMessage: `已撤销，${user.email} 回到原来的状态`,
      onSuccess: () => {
        onMutated();
        focusRow();
      },
    },
  );

  const announce = useCallback(
    (title: string, previous: string) => {
      const back = undoStatusFor(previous);
      if (!back) {
        toast.success(title);
        return;
      }
      toast.show({
        title,
        variant: "success",
        action: { label: "撤销", onClick: () => void undo.run(back) },
      });
    },
    [toast, undo],
  );

  const approve = useAsyncAction(
    async () => {
      // 乐观更新：先把这一行改成「已启用」，服务端只是来确认。
      // 局域网上这一趟只要 ~30ms，但用户在的地方不是局域网；而这次改动
      // 是站长要连着处理一叠申请的地方，每一次都等一趟就是每一次都顿一下。
      const snapshot = client.getQueryData<AdminUser[]>(USERS_KEY);
      client.setQueryData<AdminUser[]>(USERS_KEY, (current) =>
        current ? applyUserStatus(current, user.id, "approved") : current,
      );
      try {
        return await setUserStatus(user.id, "approved");
      } catch (error) {
        // 失败就把整份快照放回去。只回滚自己那一行会把这期间别处的更新一起
        // 冲掉，而快照本来就是整份列表。
        if (snapshot) client.setQueryData(USERS_KEY, snapshot);
        throw error;
      }
    },
    {
      successMessage: `已批准 ${user.email}`,
      onSuccess: () => {
        onMutated();
        focusRow();
      },
    },
  );
  const enable = useAsyncAction(
    async () => {
      // 「撤销要回到哪」必须在**发请求之前**读下来：等回调跑起来时这一行
      // 可能已经被别处的重取刷新过，那时读到的是新状态，撤销就成了空操作。
      const previous = user.status;
      await setUserStatus(user.id, "approved");
      return previous;
    },
    {
      silent: true,
      onSuccess: (previous) => {
        announce(`已恢复启用 ${user.email}`, previous);
        onMutated();
        focusRow();
      },
    },
  );
  const reject = useAsyncAction(async () => setUserStatus(user.id, "rejected"), {
    successMessage: `已拒绝 ${user.email}`,
    onSuccess: () => {
      onMutated();
      focusRow();
    },
  });
  const disable = useAsyncAction(
    async () => {
      const previous = user.status;
      await setUserStatus(user.id, "disabled");
      return previous;
    },
    {
      silent: true,
      onSuccess: (previous) => {
        announce(`已停用 ${user.email}，该账号的全部设备已登出`, previous);
        onMutated();
        focusRow();
      },
    },
  );
  const retention = useAsyncAction(async (days: number) => setUserRetention(user.id, days), {
    successMessage: `${user.email} 的保存期限已更新`,
    onSuccess: onMutated,
  });
  const cleanup = useAsyncAction(async () => cleanupUserTasks(user.id), {
    successMessage: (result) =>
      result.deleted_count
        ? `已清理 ${result.deleted_count} 个过期任务，释放 ${formatBytes(result.freed_bytes)}`
        : `${user.email} 当前没有可清理的过期数据`,
    onSuccess: onMutated,
  });

  const copyPassword = useAsyncAction(
    async () => {
      if (!temporaryPassword) return;
      await navigator.clipboard.writeText(temporaryPassword);
    },
    {
      successMessage: "临时密码已复制",
      errorMessage: "浏览器拒绝了复制，请手动选中复制",
    },
  );

  return (
    <li className={cx(styles.row, selection && styles.rowSelecting)}>
      {selection ? <label className={styles.selectBox}><input type="checkbox"
        aria-label={`选择 ${user.email}`} checked={selection.checked}
        disabled={selection.disabled} onChange={event => selection.onChange(event.target.checked)} /></label> : null}
      <div className={styles.rowBody}>
        <div className={styles.identity}>
          {/* tabIndex={-1}：不进 Tab 序列，但可以被程序聚焦。写操作做完之后
              焦点回到这里——「刚才那一行」是唯一说得通的落点。 */}
          <span className={styles.email} ref={anchorRef} tabIndex={-1}>
            {user.email}
          </span>
          <AccountBadge status={user.status} />
          {user.role === "admin" ? <span className={styles.tag}>管理员</span> : null}
          {user.must_change_password ? <span className={styles.tag}>需改密</span> : null}
          {isSelf ? <span className={styles.tag}>本人</span> : null}
        </div>

        {/* 只有计数与字节数。这一行永远不会出现任何一个任务的标题或内容。 */}
        <div className={cx(styles.usage, "mono")}>
          <span>
            占用 <b>{formatBytes(usage.total_bytes)}</b>
          </span>
          <span className={styles.dot}>·</span>
          <span>
            <b>{usage.task_count}</b> 条
          </span>
          <span className={styles.dot}>·</span>
          <span>{usage.active_count} 进行中</span>
          <span className={styles.dot}>·</span>
          <span>{usage.expired_count} 过期</span>
          <span className={styles.dot}>·</span>
          <span>保存 {user.retention_days ?? 7} 天</span>
          <span className={styles.dot}>·</span>
          <span>最后活跃 {relativeTime(usage.last_active_at)}</span>
        </div>
      </div>

      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} returnFocusRef={anchorRef} />
      {selection ? null : pending === null ? (
        <div className={styles.rowActions}>
          {can.approve ? (
            <Button variant="primary" size="sm" {...approve.buttonProps} loadingLabel="处理中…">
              批准
            </Button>
          ) : null}
          {can.reject ? (
            <Button variant="danger" size="sm" {...reject.buttonProps} loadingLabel="处理中…">
              拒绝
            </Button>
          ) : null}
          {can.disable ? (
            <Button variant="danger" size="sm" {...disable.buttonProps} loadingLabel="处理中…">
              停用
            </Button>
          ) : null}
          {can.enable ? (
            // 与「批准」分开：这一步撤得回去（回到已停用 / 已拒绝），
            // 而且它的结果不是「批准了一个申请」，toast 也不该那么说。
            <Button variant="secondary" size="sm" {...enable.buttonProps} loadingLabel="处理中…">
              恢复启用
            </Button>
          ) : null}

          <DropdownMenu
            align="end"
            trigger={
              <button
                type="button"
                className={styles.iconButton}
                aria-label={`${user.email} 的更多操作`}
              >
                <MoreIcon />
              </button>
            }
          >
            <DropdownMenuLabel>保存期限</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={String(user.retention_days ?? 7)}
              onValueChange={(next) => void retention.run(Number(next))}
            >
              <DropdownMenuRadioItem value="7" closeOnSelect>
                7 天
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="14" closeOnSelect>
                14 天
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>

            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={cleanup.pending}
              onSelect={() => void cleanup.run()}
            >
              清理过期数据
            </DropdownMenuItem>
            {isSelf ? <DropdownMenuItem onSelect={() => setPasswordOpen(true)}>修改密码</DropdownMenuItem> : null}
            {can.resetPassword ? (
              <DropdownMenuItem onSelect={() => setPending("reset")}>重置密码</DropdownMenuItem>
            ) : null}
            {can.revokeSessions ? (
              <DropdownMenuItem onSelect={() => setPending("revoke")}>强制下线</DropdownMenuItem>
            ) : null}
            {can.remove ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem danger onSelect={() => setPending("delete")}>
                  删除账号
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenu>
        </div>
      ) : (
        <div className={styles.rowActions}>
          {pending === "reset" ? (
            <ConfirmAction
              label="重置密码"
              confirmLabel="确认重置？会立即登出该账号"
              size="sm"
              autoArm
              armDwellMs={ARM_DWELL_MS}
              timeout={6000}
              loadingLabel="重置中…"
              onDisarm={() => setPending(null)}
              onConfirm={async () => {
                const result = await resetUserPassword(user.id);
                // 明文只有这一次机会。先交给上层放进 state，再刷新列表。
                onTemporaryPassword(user.id, result.temporary_password);
                setPending(null);
                toast.success(`${user.email} 的密码已重置`, "请把下面的临时密码当面转交本人");
                // 确认按钮这一下就没了，而下一步一定是把明文拿走——
                // 焦点直接送到「复制」上，键盘用户按一下就完事。
                focusAfterAction(() => copyRef.current);
              }}
            />
          ) : null}

          {pending === "revoke" ? (
            <ConfirmAction
              label="强制下线"
              confirmLabel="确认让全部设备下线？"
              size="sm"
              autoArm
              armDwellMs={ARM_DWELL_MS}
              timeout={6000}
              loadingLabel="处理中…"
              onDisarm={() => setPending(null)}
              onConfirm={async () => {
                await revokeUserSessions(user.id);
                setPending(null);
                onMutated();
                toast.success(`${user.email} 的全部登录会话已失效`);
                focusRow();
              }}
            />
          ) : null}

          {pending === "delete" ? (
            <ConfirmAction
              label="删除账号"
              confirmLabel="确认删除？不可撤销"
              size="sm"
              autoArm
              armDwellMs={ARM_DWELL_MS}
              timeout={6000}
              loadingLabel="删除中…"
              onDisarm={() => setPending(null)}
              onConfirm={async () => {
                const result = await deleteUser(user.id);
                setPending(null);
                onMutated();
                toast.success(
                  `已删除 ${user.email}`,
                  `同时清除 ${result.deleted_tasks} 个任务，释放 ${formatBytes(result.freed_bytes)}`,
                );
                // 整行连同锚点一起消失了，焦点只能往上一层还：分区标题。
                focusAfterAction(() => document.getElementById(USERS_TITLE_ID));
              }}
            />
          ) : null}
        </div>
      )}

      {/* 删除的后果必须在**布防的时候**就说清楚，而不是等点完才说。 */}
      {!selection && pending === "delete" ? (
        <p className={cx(styles.callout, styles.calloutLabel)}>
          删除会连同 {user.email} 的全部任务、媒体和导出文件一起清除，且无法撤销。
        </p>
      ) : null}

      {temporaryPassword ? (
        <div className={styles.callout}>
          <span className={styles.calloutLabel}>
            {user.email} 的临时密码，只显示这一次，请立刻转交本人。刷新这一页就没了。
          </span>
          <code className={cx(styles.calloutValue, "mono")}>{temporaryPassword}</code>
          <div className={styles.calloutActions}>
            <Button ref={copyRef} variant="secondary" size="sm" {...copyPassword.buttonProps}>
              复制
            </Button>
            <Button variant="ghost" size="sm" onClick={onDismissTemporaryPassword}>
              关闭
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}
