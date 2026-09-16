/**
 * 运行概览。
 *
 * 四个数字回答四个问题：有没有人在等我审批、队列堵不堵、磁盘还剩多少、
 * 名额还剩几个。它们是这一页上唯一会**自己变**的数据（别人在提交任务、
 * 别人在注册），所以只有这一屏按 30 秒刷新，其余分区都靠手动或写操作触发。
 *
 * 「按平台失败次数」只有计数，没有标题、地址与错误原文——后端 `failures`
 * 返回的就是 `{source_type: count}`，这是隐私边界的一部分，不要「顺便」
 * 去任务接口捞明细。
 */
import { Button } from "../components/Button";
import { Skeleton } from "../components/Skeleton";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import { formatBytes } from "../workbench/format";
import { abuseRows, failureChips, relativeTime } from "./adminState";
import { useOverview } from "./useAdminData";
import styles from "./admin.module.css";

export function OverviewSection() {
  const overview = useOverview();

  const refresh = useAsyncAction(async () => {
    await overview.refetch();
  }, { successMessage: "运行概览已刷新" });

  if (overview.isPending) {
    return (
      <div className={styles.loading}>
        <Skeleton height={112} />
        <Skeleton height={96} />
      </div>
    );
  }

  if (overview.isError || !overview.data) {
    return (
      <div className={styles.stack}>
        <p className={styles.inlineError}>
          {overview.error instanceof Error ? overview.error.message : "无法读取运行概览"}
        </p>
        <div>
          <Button variant="secondary" {...refresh.buttonProps}>
            重试
          </Button>
        </div>
      </div>
    );
  }

  const data = overview.data;
  const chips = failureChips(data.failures);
  const attacks = abuseRows(data.abuse);

  return (
    <section className={styles.stack} aria-label="运行概览">
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>运行概览</h2>
        <span className={styles.sectionNote}>队列与磁盘每 30 秒自动更新</span>
        <div className={styles.grow} />
        <Button variant="secondary" size="sm" {...refresh.buttonProps} loadingLabel="刷新中…">
          刷新
        </Button>
      </div>

      <div className={styles.metrics}>
        <article className={styles.metric}>
          <span className={styles.metricLabel}>待审核账号</span>
          <span className={cx(styles.metricValue, "mono")}>{data.accounts.users_pending}</span>
          <span className={styles.metricNote}>
            {data.accounts.users_pending > 0 ? "需要你处理" : "暂时没有申请"}
          </span>
        </article>

        <article className={styles.metric}>
          <span className={styles.metricLabel}>活动队列</span>
          <span className={cx(styles.metricValue, "mono")}>
            {data.queue.active}
            <span className={styles.metricUnit}> / {data.queue.limit}</span>
          </span>
          <span className={cx(styles.metricNote, "mono")}>
            {data.queue.pending} 排队 · {data.queue.processing} 处理中
          </span>
        </article>

        <article className={styles.metric}>
          <span className={styles.metricLabel}>磁盘剩余</span>
          <span className={cx(styles.metricValue, "mono")}>{formatBytes(data.disk.free_bytes)}</span>
          {/* 告警不只靠颜色：低于阈值时多出一枚**带文字**的角标。 */}
          {data.disk.below_threshold ? (
            <span className={styles.alertBadge}>低于阈值，会拒收新任务</span>
          ) : null}
          <span className={cx(styles.metricNote, "mono")}>
            低于 {formatBytes(data.disk.min_free_bytes)} 会拒绝新任务
          </span>
        </article>

        <article className={styles.metric}>
          <span className={styles.metricLabel}>剩余名额</span>
          <span className={cx(styles.metricValue, "mono")}>{data.seats_left}</span>
          <span className={cx(styles.metricNote, "mono")}>
            上限 {data.registration.max_users}
            {data.registration.open ? "" : " · 注册已暂停"}
          </span>
        </article>
      </div>

      <div className={styles.card}>
        <h3 className={styles.cardTitle}>转录进程与版本</h3>
        <div className={styles.facts}>
          <span>
            <span className={styles.factKey}>转录进程 </span>
            <span className={cx(data.worker.ok ? styles.factValue : styles.factWarn, "mono")}>
              {data.worker.active_workers} / {data.worker.expected_workers}
            </span>
            {data.worker.ok ? null : <span className={styles.factWarn}>（心跳异常）</span>}
          </span>
          <span>
            <span className={styles.factKey}>最近心跳 </span>
            <span className={cx(styles.factValue, "mono")}>
              {relativeTime(data.worker.latest_heartbeat, new Date(), "没有心跳记录")}
            </span>
          </span>
          <span>
            <span className={styles.factKey}>每人同时 </span>
            <span className={cx(styles.factValue, "mono")}>{data.queue.per_user_limit}</span>
          </span>
          <span>
            <span className={styles.factKey}>版本 </span>
            <span className={cx(styles.factValue, "mono")}>{data.version}</span>
          </span>
        </div>
      </div>

      <div className={styles.card}>
        <h3 className={styles.cardTitle}>按平台失败次数</h3>
        {chips.length === 0 ? (
          <p className={styles.sectionNote}>暂时没有失败的任务。</p>
        ) : (
          <div className={styles.chips}>
            {chips.map((chip) => (
              <span key={chip.source} className={styles.chip}>
                {chip.label}
                <b className="mono">{chip.count}</b>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 站长得能在自己站里看见「有没有人在敲门」，而不是每次都 ssh 上去翻
          nginx 日志。这张卡只回答两个问题：在发生什么、是谁在敲。 */}
      <div className={styles.card}>
        <h3 className={styles.cardTitle}>站内防护</h3>
        {attacks.length === 0 ? (
          <p className={styles.sectionNote}>
            最近一天没有触发任何防护。统计自 {relativeTime(
              new Date(data.abuse.since * 1000).toISOString(), new Date(), "服务启动",
            )} 开始，重启服务会归零。
          </p>
        ) : (
          <>
            <div className={styles.facts}>
              {attacks.map((row) => (
                <span key={row.kind}>
                  <span className={styles.factKey}>{row.label} </span>
                  <span className={cx(styles.factValue, "mono")}>{row.lastHour}</span>
                  <span className={styles.factKey}> / 小时 · </span>
                  <span className={cx(styles.factValue, "mono")}>{row.lastDay}</span>
                  <span className={styles.factKey}> / 天</span>
                </span>
              ))}
            </div>
            {/* 每枚角标都要带上是哪一类事件：两个不同事件常常来自同一个地址，
                只印地址的话站长看到的是两枚一模一样的 127.0.0.1，分不出谁是谁。 */}
            {attacks.some((row) => row.sources.length > 0) ? (
              <div className={styles.chips}>
                {attacks.flatMap((row) =>
                  row.sources.map((item) => (
                    <span key={`${row.kind}:${item.source}`} className={styles.chip}>
                      {row.label} · {item.source}
                      <b className="mono">{item.count}</b>
                    </span>
                  )),
                )}
              </div>
            ) : null}
            <p className={styles.sectionNote}>
              计数自 {relativeTime(
                new Date(data.abuse.since * 1000).toISOString(), new Date(), "服务启动",
              )} 起，重启归零；逐条记录在服务器的 nginx 日志里。
            </p>
          </>
        )}
      </div>
    </section>
  );
}
