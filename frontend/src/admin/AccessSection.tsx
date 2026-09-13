/**
 * 注册与名额。
 *
 * 两件事，一张卡一件：
 *   1. 公开注册的开关与名额上限（PATCH /api/admin/registration）；
 *   2. 邀请码：签发、看还剩几次、撤销（GET/POST/DELETE /api/admin/invites）。
 *
 * 邀请码明文**只在签发那一次的响应里**出现，服务端只存哈希。所以这里
 * 和临时密码一样：只放进 React state，不写任何浏览器存储、不进 URL、
 * 不打日志；离开这一屏或刷新就没了，站长必须当场把它发出去。
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import {
  createInvite,
  revokeInvite,
  saveRegistration,
  type InviteRecord,
} from "../api/admin";
import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { Field } from "../components/Field";
import { Skeleton } from "../components/Skeleton";
import { describeError, useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import { absoluteTime, expiryText, inviteLink, inviteStateLabel } from "./adminState";
import { invalidateAfterAccessAction, useInvites, useRegistration } from "./useAdminData";
import styles from "./admin.module.css";

/** 与 ConfirmAction 的说明同一个理由：不让一次双击既布防又确认。 */
const ARM_DWELL_MS = 400;

export function AccessSection() {
  const client = useQueryClient();
  const registration = useRegistration();
  const invites = useInvites();

  return (
    <section className={styles.stack} aria-label="注册与名额">
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>注册与名额</h2>
        <span className={styles.sectionNote}>
          决定谁能注册进来：公开开关管所有人，邀请码管指定的人。
        </span>
      </div>

      {registration.isPending ? (
        <Skeleton height={180} />
      ) : registration.isError || !registration.data ? (
        <p className={styles.inlineError}>
          {registration.error instanceof Error ? registration.error.message : "无法读取注册设置"}
        </p>
      ) : (
        <RegistrationCard
          open={registration.data.open}
          maxUsers={registration.data.max_users}
          usersTotal={registration.data.users_total}
          seatsLeft={registration.data.seats_left}
          onSaved={() => invalidateAfterAccessAction(client)}
        />
      )}

      <InviteCard
        loading={invites.isPending}
        error={invites.isError ? describeError(invites.error) : null}
        invites={invites.data ?? []}
        onChanged={() => invalidateAfterAccessAction(client)}
      />
    </section>
  );
}

/* ── 注册开关与名额 ───────────────────────────────────────────────────── */

function RegistrationCard({
  open,
  maxUsers,
  usersTotal,
  seatsLeft,
  onSaved,
}: {
  open: boolean;
  maxUsers: number;
  usersTotal: number;
  seatsLeft: number;
  onSaved: () => void;
}) {
  const [nextOpen, setNextOpen] = useState(open);
  const [seats, setSeats] = useState(String(maxUsers));
  const [error, setError] = useState<string | null>(null);

  const save = useAsyncAction(
    async () => {
      setError(null);
      const value = Number(seats);
      // 服务端的规则是 1–200 且不小于当前账号数；这里只挡住「根本不是数字」，
      // 其余交给服务端裁决，不在前端再抄一份必然会漂移的规则。
      if (!Number.isInteger(value)) throw new Error("名额必须是整数");
      return saveRegistration(nextOpen, value);
    },
    {
      successMessage: (result) =>
        result.open
          ? `公开注册已开放，名额 ${result.max_users} 个`
          : "公开注册已暂停，新的注册请求会被明确拒绝",
      onSuccess: onSaved,
      onError: (caught) => setError(describeError(caught)),
      silent: true,
    },
  );

  const dirty = nextOpen !== open || seats !== String(maxUsers);

  return (
    <div className={styles.card}>
      <h3 className={styles.cardTitle}>公开注册</h3>

      <div className={styles.switchRow}>
        {/* 开关状态写在 aria-pressed 上；文案也跟着变，不只靠滑块位置。 */}
        <button
          type="button"
          className={styles.switch}
          data-press="lift"
          aria-pressed={nextOpen}
          onClick={() => setNextOpen((current) => !current)}
        >
          <span className={styles.switchTrack} aria-hidden="true">
            <span className={styles.switchKnob} />
          </span>
          {nextOpen ? "开放注册" : "暂停注册"}
        </button>
        <span className={styles.sectionNote}>
          {nextOpen
            ? "任何人都可以提交申请，仍需你在「账号管理」里逐个批准。"
            : "关闭后，没有邀请码的人会被直接拒绝。"}
        </span>
      </div>

      <div className={styles.seatRow}>
        <Field
          className={styles.seatField}
          label="最多账号数"
          value={seats}
          onChange={setSeats}
          required
          hint="1–200，且不能小于当前账号数。"
          onSubmit={() => void save.run()}
        />
        <Button variant="primary" disabled={!dirty} {...save.buttonProps} loadingLabel="保存中…">
          保存
        </Button>
      </div>

      <p className={cx(styles.seatUsage, "mono")}>
        已用 {usersTotal} / {maxUsers} 个，剩余 {seatsLeft} 个
      </p>

      {error ? <p className={styles.inlineError}>{error}</p> : null}
    </div>
  );
}

/* ── 邀请码 ───────────────────────────────────────────────────────────── */

function InviteCard({
  loading,
  error,
  invites,
  onChanged,
}: {
  loading: boolean;
  error: string | null;
  invites: readonly InviteRecord[];
  onChanged: () => void;
}) {
  const [label, setLabel] = useState("");
  const [uses, setUses] = useState("1");
  const [ttl, setTtl] = useState("7");
  const [issued, setIssued] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const create = useAsyncAction(
    async () => {
      setFormError(null);
      const maxUses = Number(uses);
      if (!Number.isInteger(maxUses)) throw new Error("使用次数必须是整数");
      const trimmedTtl = ttl.trim();
      const ttlDays = trimmedTtl === "" ? null : Number(trimmedTtl);
      if (ttlDays !== null && !Number.isInteger(ttlDays)) throw new Error("有效期必须是整数天数");
      return createInvite({ label: label.trim(), max_uses: maxUses, ttl_days: ttlDays });
    },
    {
      silent: true,
      onSuccess: (result) => {
        // 明文只有这一次。放进 state，不落任何存储。
        setIssued(result.code);
        setLabel("");
        onChanged();
      },
      onError: (caught) => setFormError(describeError(caught)),
    },
  );

  const copy = useAsyncAction(
    async () => {
      if (!issued) return;
      await navigator.clipboard.writeText(inviteLink(window.location.origin, issued));
    },
    {
      successMessage: "邀请链接已复制",
      errorMessage: "浏览器拒绝了复制，请手动选中复制",
    },
  );

  return (
    <div className={styles.card}>
      <h3 className={styles.cardTitle}>邀请码</h3>
      <p className={styles.sectionNote}>
        用邀请码注册的人会直接开通，不需要再等审核；公开注册暂停时它照样有效。
      </p>

      <div className={styles.formGrid}>
        <Field
          label="备注"
          value={label}
          onChange={setLabel}
          maxLength={60}
          placeholder="给谁用的"
          hint="最多 60 个字符，只有你看得到。"
        />
        <Field
          label="可用次数"
          value={uses}
          onChange={setUses}
          required
          hint="1–50 次。"
          onSubmit={() => void create.run()}
        />
        <Field
          label="有效期（天）"
          value={ttl}
          onChange={setTtl}
          hint="1–90 天；留空表示不过期。"
          onSubmit={() => void create.run()}
        />
      </div>

      <div className={styles.formActions}>
        <Button variant="primary" {...create.buttonProps} loadingLabel="生成中…">
          生成邀请码
        </Button>
      </div>

      {formError ? <p className={styles.inlineError}>{formError}</p> : null}

      {issued ? (
        <div className={styles.callout}>
          <span className={styles.calloutLabel}>
            邀请码只显示这一次，服务端只保存它的哈希。刷新这一页就再也拿不到了。
          </span>
          <code className={cx(styles.calloutValue, "mono")}>{issued}</code>
          <code className={cx(styles.calloutValue, "mono")}>
            {inviteLink(window.location.origin, issued)}
          </code>
          <div className={styles.calloutActions}>
            <Button variant="secondary" size="sm" {...copy.buttonProps}>
              复制链接
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setIssued(null)}>
              关闭
            </Button>
          </div>
        </div>
      ) : null}

      {loading ? (
        <Skeleton height={72} />
      ) : error ? (
        <p className={styles.inlineError}>{error}</p>
      ) : invites.length === 0 ? (
        <p className={styles.empty}>
          还没有邀请码。生成一条发给朋友，对方注册后可以直接使用。
        </p>
      ) : (
        <ul className={styles.rows}>
          {invites.map((invite) => (
            <li
              key={invite.id}
              className={cx(styles.invite, invite.state !== "active" && styles.inviteSpent)}
            >
              <div className={styles.inviteMain}>
                <span className={styles.inviteLabel}>{invite.label || "无备注"}</span>
                <span className={styles.inviteMeta}>
                  <span>{inviteStateLabel(invite)}</span>
                  <span className={styles.dot}>·</span>
                  <span className="mono">
                    已用 {invite.used_count}/{invite.max_uses}
                  </span>
                  <span className={styles.dot}>·</span>
                  <span title={absoluteTime(invite.expires_at)}>
                    {expiryText(invite.expires_at)}
                  </span>
                </span>
              </div>
              <RevokeInvite id={invite.id} onChanged={onChanged} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RevokeInvite({ id, onChanged }: { id: string; onChanged: () => void }) {
  return (
    <ConfirmAction
      label="撤销"
      confirmLabel="确认撤销？立即失效"
      size="sm"
      armDwellMs={ARM_DWELL_MS}
      timeout={6000}
      loadingLabel="撤销中…"
      onConfirm={async () => {
        await revokeInvite(id);
        onChanged();
      }}
      actionOptions={{ successMessage: "邀请码已撤销，这条链接立即失效" }}
    />
  );
}
