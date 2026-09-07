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
 */
import { useState } from "react";

import type { AdminUser } from "../api/admin";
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
import { formatBytes } from "../workbench/format";
import { availableActions, relativeTime } from "./adminState";
import { AccountBadge } from "./AccountBadge";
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
  currentUserId,
  temporaryPassword,
  onTemporaryPassword,
  onDismissTemporaryPassword,
  onMutated,
}: UserRowProps) {
  const toast = useToast();
  const [pending, setPending] = useState<PendingConfirm>(null);
  const can = availableActions(user, currentUserId);
  const isSelf = currentUserId !== null && user.id === currentUserId;
  const usage = user.usage;

  const approve = useAsyncAction(async () => setUserStatus(user.id, "approved"), {
    successMessage: `已批准 ${user.email}`,
    onSuccess: onMutated,
  });
  const reject = useAsyncAction(async () => setUserStatus(user.id, "rejected"), {
    successMessage: `已拒绝 ${user.email}`,
    onSuccess: onMutated,
  });
  const disable = useAsyncAction(async () => setUserStatus(user.id, "disabled"), {
    successMessage: `已停用 ${user.email}，该账号的全部设备已登出`,
    onSuccess: onMutated,
  });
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
    <li className={styles.row}>
      <div className={styles.rowBody}>
        <div className={styles.identity}>
          <span className={styles.email}>{user.email}</span>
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

      {pending === null ? (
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
            <Button variant="secondary" size="sm" {...approve.buttonProps} loadingLabel="处理中…">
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
              }}
            />
          ) : null}
        </div>
      )}

      {/* 删除的后果必须在**布防的时候**就说清楚，而不是等点完才说。 */}
      {pending === "delete" ? (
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
            <Button variant="secondary" size="sm" {...copyPassword.buttonProps}>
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
