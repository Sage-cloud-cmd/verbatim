import { queryOptions, useQuery } from "@tanstack/react-query";
import type { OffsiteBackup, SystemStatus } from "@verbatim/contract";
import { useId } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { ErrorNote } from "../../components/common";
import { Icon } from "../../components/Icon";
import { formatBytes, formatRelative } from "../../lib/format";

const systemQuery = queryOptions({
  queryKey: ["admin", "system"] as const,
  queryFn: ({ signal }) => api("systemStatus", {}, { signal }),
  staleTime: 60_000,
});

/** Below this share of free space the disk row turns orange. */
const LOW_DISK = 0.1;

function OffsiteNote({ offsite }: { offsite: OffsiteBackup }) {
  const success = offsite.lastSuccessAt
    ? `最近成功 ${formatRelative(offsite.lastSuccessAt)}`
    : null;
  switch (offsite.health) {
    case "off":
      return (
        <div className="note note-warn system-note" role="status">
          <Icon name="cloud_off" />
          <span className="note-text">
            <b>还没有异地备份：服务器一旦被回收，所有数据都会丢失</b>
            <span>
              在自己电脑的 Verbatim 仓库里运行 <code>bash deploy/backup-setup.sh</code>，说明见{" "}
              <code>deploy/RESTORE.md</code>
            </span>
          </span>
        </div>
      );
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

function Facts({ status }: { status: SystemStatus }) {
  const { storage, backups, mediaRetentionDays } = status;
  const free = storage.diskFreeBytes;
  const total = storage.diskTotalBytes;
  const local = backups.local;
  const lowDisk = free !== null && total !== null && total > 0 && free / total < LOW_DISK;
  return (
    <div className="system-list">
      <Row
        label="音频"
        value={`${formatBytes(storage.audioBytes)} · ${storage.audioFiles} 个文件`}
      />
      <Row
        label="音频保留"
        value={mediaRetentionDays === null ? "永久" : `${mediaRetentionDays} 天`}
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

/** Admin: where the disk goes and whether the data would survive losing the server. */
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
        <Facts status={system.data} />
      ) : system.isPending ? (
        <p className="system-list system-empty">加载中…</p>
      ) : null}
    </section>
  );
}
