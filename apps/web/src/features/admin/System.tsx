import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MediaRetentionDays, OffsiteBackup, SystemStatus } from "@verbatim/contract";
import { useId, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { afterAudioChange, keys, meQuery, systemQuery } from "../../api/queries";
import { ErrorNote } from "../../components/common";
import { ConfirmDialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Segmented } from "../../components/Segmented";
import { toast } from "../../components/toast";
import { clearedMessage, formatBytes, formatRelative } from "../../lib/format";

/** Below this share of free space the disk row turns orange. */
const LOW_DISK = 0.1;

type Choice = "30" | "90" | "180" | "forever";
const choices = [
  { value: "30", label: "30 天" },
  { value: "90", label: "90 天" },
  { value: "180", label: "180 天" },
  { value: "forever", label: "永久" },
] as const satisfies readonly { value: Choice; label: string }[];

const toChoice = (days: MediaRetentionDays): Choice => (days === null ? "forever" : `${days}`);
const toDays = (choice: Choice): MediaRetentionDays =>
  choice === "forever" ? null : (Number(choice) as 30 | 90 | 180);
/** Whether `next` keeps audio for less time than `current` (and so deletes some). */
const shorter = (next: MediaRetentionDays, current: MediaRetentionDays) =>
  next !== null && (current === null || next < current);
const retentionLabel = (days: MediaRetentionDays) =>
  days === null ? "音频改为永久保留" : `音频保留改为 ${days} 天`;

/** The off-site copy when it is set up; while it is not, the facts list says so in one row. */
function OffsiteNote({ offsite }: { offsite: OffsiteBackup }) {
  const success = offsite.lastSuccessAt
    ? `最近成功 ${formatRelative(offsite.lastSuccessAt)}`
    : null;
  switch (offsite.health) {
    case "off":
      return null;
    case "ok":
      return (
        <div className="note note-ok system-note" role="status">
          <Icon name="check_circle" />
          <span className="note-text">
            异地备份正常
            {offsite.lastSuccessAt ? ` · 最近 ${formatRelative(offsite.lastSuccessAt)}` : ""}
            {offsite.bytes !== null ? ` · ${formatBytes(offsite.bytes)}` : ""}
          </span>
        </div>
      );
    case "late":
      return (
        <div className="note note-error system-note" role="alert">
          <Icon name="schedule" />
          <span className="note-text">
            <b>
              {success
                ? `异地备份超过 36 小时没有更新（${success}）`
                : "异地备份已设置，但还没有成功上传过"}
            </b>
            <span>
              检查服务器上的定时任务：<code>systemctl list-timers verbatim-backup.timer</code>
            </span>
          </span>
        </div>
      );
    case "failing":
      return (
        <div className="note note-error system-note" role="alert">
          <Icon name="error" />
          <span className="note-text">
            <b>异地备份失败：{offsite.error ?? "原因不明"}</b>
            {success ? <span>{success}，之后的数据还没有异地副本</span> : null}
          </span>
        </div>
      );
  }
}

function Row({ label, value, tone }: { label: string; value: string; tone?: "warn" }) {
  return (
    <div className="system-row">
      <span className="system-label">{label}</span>
      <span className="system-value tabular" data-tone={tone}>
        {value}
      </span>
    </div>
  );
}

/** 「音频保留」: shortening asks first when it deletes audio; lengthening applies at once. */
function Retention({ status }: { status: SystemStatus }) {
  const queryClient = useQueryClient();
  const current = status.mediaRetentionDays;
  const [asking, setAsking] = useState<MediaRetentionDays | undefined>(undefined);
  const save = useMutation({
    mutationFn: (days: MediaRetentionDays) =>
      api("updateSiteSettings", { body: { mediaRetentionDays: days } }),
    onSuccess: (next, days) => {
      setAsking(undefined);
      queryClient.setQueryData(keys.system, next);
      afterAudioChange(queryClient);
      toast.success(retentionLabel(days));
    },
    onError: (e) => {
      setAsking(undefined);
      toast.error(describeError(e));
    },
  });
  const goes = (days: MediaRetentionDays) =>
    status.audioOlderThan.find((o) => o.days === days) ?? { files: 0, bytes: 0 };

  function pick(choice: Choice) {
    const days = toDays(choice);
    if (days === current || save.isPending) return;
    if (shorter(days, current) && goes(days).files > 0) setAsking(days);
    else save.mutate(days);
  }

  // While a change is asked about or saving, the control already shows it.
  const shown = save.isPending ? save.variables : asking !== undefined ? asking : current;
  const asked = asking ?? null;
  return (
    <div className="system-row retention-row">
      <span className="system-label">音频保留</span>
      <Segmented
        options={choices}
        value={toChoice(shown === undefined ? current : shown)}
        onChange={pick}
        label="音频保留"
        variant="field"
        className="retention-seg"
      />
      <ConfirmDialog
        open={asking !== undefined}
        title={`把音频保留改为 ${asked ?? ""} 天？`}
        icon="schedule"
        body={`超过 ${asked ?? ""} 天的 ${goes(asked).files} 个音频（${formatBytes(goes(asked).bytes)}）会在一小时内删除，文字和笔记不受影响。`}
        confirmLabel={`改为 ${asked ?? ""} 天`}
        severe
        busy={save.isPending}
        onConfirm={() => save.mutate(asked)}
        onClose={() => setAsking(undefined)}
      />
    </div>
  );
}

function Facts({ status }: { status: SystemStatus }) {
  const { storage, backups } = status;
  const free = storage.diskFreeBytes;
  const total = storage.diskTotalBytes;
  const local = backups.local;
  const lowDisk = free !== null && total !== null && total > 0 && free / total < LOW_DISK;
  return (
    <div className="system-list">
      <Retention status={status} />
      <Row
        label="音频"
        value={`${formatBytes(storage.audioBytes)} · ${storage.audioFiles} 个文件`}
      />
      <Row label="封面" value={formatBytes(storage.coverBytes)} />
      <Row label="数据库" value={formatBytes(storage.databaseBytes)} />
      <Row
        label="本机备份"
        value={
          local
            ? `${local.count} 份 · 最近 ${formatRelative(local.lastAt)} · ${formatBytes(storage.backupBytes)}`
            : "还没有"
        }
      />
      {backups.offsite.health === "off" ? <Row label="异地备份" value="未开启" /> : null}
      <Row
        label="磁盘"
        value={
          free !== null && total !== null
            ? `剩余 ${formatBytes(free)}，共 ${formatBytes(total)}`
            : "读不到"
        }
        tone={lowDisk ? "warn" : undefined}
      />
    </div>
  );
}

type Account = SystemStatus["users"][number];

/** Each account's videos and audio, largest first, with 「清理音频」; then the whole site's. */
function AudioByAccount({ status }: { status: SystemStatus }) {
  const queryClient = useQueryClient();
  const meId = useQuery(meQuery).data?.id;
  const [asking, setAsking] = useState<Account | "all" | null>(null);
  const clear = useMutation({
    mutationFn: (target: Account | "all") =>
      target === "all"
        ? api("clearAllMedia", {})
        : api("clearUserMedia", { params: { id: target.id } }),
    onSuccess: (cleared) => {
      setAsking(null);
      toast.success(clearedMessage(cleared));
      afterAudioChange(queryClient);
    },
    onError: (e) => {
      setAsking(null);
      toast.error(describeError(e, { not_found: "这个账号已经不在了" }));
    },
  });
  const total = status.users.reduce(
    (sum, u) => ({ files: sum.files + u.audioFiles, bytes: sum.bytes + u.audioBytes }),
    { files: 0, bytes: 0 },
  );
  const person = asking !== null && asking !== "all" ? asking : null;

  return (
    <>
      <h3 className="eyebrow system-head">各账号的音频</h3>
      <div className="audio-users">
        <div className="audio-users-head" aria-hidden="true">
          <span>用户</span>
          <span>视频</span>
          <span>音频</span>
          <span />
        </div>
        {status.users.map((u) => (
          <div key={u.id} className="audio-user" data-off={u.disabled}>
            <span className="audio-user-who">
              <b>
                <span className="audio-user-name" title={u.name}>
                  {u.name}
                </span>
                {u.id === meId ? <span className="user-me">（你）</span> : null}
                {u.disabled ? (
                  <span className="user-state" data-off="true">
                    已停用
                  </span>
                ) : null}
              </b>
              <span className="ellipsis" title={u.email}>
                {u.email}
              </span>
            </span>
            <span className="audio-user-cells">
              <span className="audio-user-videos tabular">
                {u.videos}
                <span className="only-narrow"> 个视频</span>
              </span>
              <span className="audio-user-bytes tabular">
                {u.audioFiles > 0 ? (
                  formatBytes(u.audioBytes)
                ) : (
                  <span className="only-wide">—</span>
                )}
                {u.audioFiles > 0 ? (
                  <span className="only-narrow"> · {u.audioFiles} 个音频</span>
                ) : (
                  <span className="only-narrow"> 没有音频</span>
                )}
              </span>
            </span>
            <button
              type="button"
              className="btn btn-gray btn-sm audio-user-clear"
              disabled={u.audioFiles === 0 || clear.isPending}
              onClick={() => setAsking(u)}
            >
              清理音频
            </button>
          </div>
        ))}
      </div>

      <div className="system-list">
        <div className="system-row clear-all-row">
          <span className="clear-all-text">
            <span className="system-label">清理全站音频</span>
            <span className="tabular">
              {total.files > 0
                ? `${total.files} 个音频 · ${formatBytes(total.bytes)}`
                : "现在没有音频"}
            </span>
          </span>
          <button
            type="button"
            className="btn btn-danger-soft btn-sm"
            disabled={total.files === 0 || clear.isPending}
            onClick={() => setAsking("all")}
          >
            清理全站音频
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={asking !== null}
        title={asking === "all" ? "清理全站的音频？" : "清理这个账号的音频？"}
        icon="delete"
        body={
          asking === "all" ? (
            <>
              <span className="ellipsis dialog-subject tabular">
                全站 {total.files} 个音频 · {formatBytes(total.bytes)}
              </span>
              所有人的音频都会删除，不能恢复：不能再用音频播放和精确跳转，本地上传、抖音、小鹅通的视频不能再重新转录。正在转录的视频会跳过；文字、笔记、封面都保留。
            </>
          ) : (
            <>
              <span className="ellipsis dialog-subject" title={person?.email}>
                {person?.name} · {person?.email}
              </span>
              {person
                ? `${person.audioFiles} 个音频（${formatBytes(person.audioBytes)}）会删除，不能恢复：对方不能再用音频播放和精确跳转，本地上传、抖音、小鹅通的视频不能再重新转录。正在转录的视频会跳过；文字、笔记、封面都保留。`
                : null}
            </>
          )
        }
        confirmLabel={asking === "all" ? "全部清理" : "清理音频"}
        severe
        busy={clear.isPending}
        onConfirm={() => asking !== null && clear.mutate(asking)}
        onClose={() => setAsking(null)}
      />
    </>
  );
}

/** Admin: how long audio stays, where the disk goes, and whether the data would survive losing the server. */
export function SystemAdmin() {
  const id = useId();
  const system = useQuery(systemQuery);
  return (
    <section className="system" aria-labelledby={id}>
      <h2 id={id} className="eyebrow system-head">
        存储与备份
      </h2>
      {system.isError ? (
        <ErrorNote message={describeError(system.error)} onRetry={() => void system.refetch()} />
      ) : null}
      {system.data ? <OffsiteNote offsite={system.data.backups.offsite} /> : null}
      {system.data ? (
        <>
          <Facts status={system.data} />
          <p className="admin-hint system-hint">
            音频是转录后留下的录音，用来播放、精确跳转和重新转录。到期的音频在一小时内删除；文字、笔记和封面一直保留。
          </p>
          <AudioByAccount status={system.data} />
        </>
      ) : system.isPending ? (
        <p className="system-list system-empty">加载中…</p>
      ) : null}
    </section>
  );
}
