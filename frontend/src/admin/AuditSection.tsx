/**
 * 操作记录。
 *
 * 后端对**每一条**写操作都会记一笔（见 api/routes/admin.py 里的 `audit(...)`），
 * 这里把最近 100 条按时间倒序摊开。动作名从 adminState 的 AUDIT_LABEL 翻译，
 * 那张表必须与服务端写进去的键一一对应，少一条就会在页面上露出一个英文键。
 *
 * 时间是「相对 + 完整」两份：扫一眼看相对时间，对账时把鼠标停上去看完整时间。
 * 记录里只有账号邮箱与一句人写的摘要，没有任何任务内容——服务端的
 * `append_audit` 明确要求 detail 不许带临时密码、AI 密钥或导入令牌。
 */
import { Button } from "../components/Button";
import { Skeleton } from "../components/Skeleton";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import { absoluteTime, auditLabel, relativeTime } from "./adminState";
import { useAudit } from "./useAdminData";
import styles from "./admin.module.css";

export function AuditSection() {
  const audit = useAudit();

  const refresh = useAsyncAction(async () => {
    await audit.refetch();
  }, { successMessage: "操作记录已刷新" });

  const rows = audit.data ?? [];

  return (
    <section className={styles.stack} aria-label="操作记录">
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>操作记录</h2>
        <span className={styles.sectionNote}>后台的每一次写操作都会留痕，保留 90 天。</span>
        <div className={styles.grow} />
        <Button variant="secondary" size="sm" {...refresh.buttonProps} loadingLabel="刷新中…">
          刷新
        </Button>
      </div>

      {audit.isPending ? (
        <div className={styles.loading} aria-busy="true">
          <Skeleton height={64} />
          <Skeleton height={64} />
          <Skeleton height={64} />
        </div>
      ) : audit.isError ? (
        <p className={styles.inlineError}>
          {audit.error instanceof Error ? audit.error.message : "无法读取操作记录"}
        </p>
      ) : rows.length === 0 ? (
        <p className={styles.empty}>还没有后台操作记录。</p>
      ) : (
        <ul className={styles.auditList}>
          {rows.map((entry) => (
            <li key={entry.id} className={styles.auditRow}>
              <time
                className={cx(styles.auditTime, "mono")}
                dateTime={entry.created_at}
                title={absoluteTime(entry.created_at)}
              >
                {relativeTime(entry.created_at, new Date(), "时间不详")}
              </time>
              <div className={styles.auditBody}>
                <span className={styles.auditAction}>{auditLabel(entry)}</span>
                <span className={styles.auditDetail}>
                  {entry.target_email ? `对象 ${entry.target_email} · ` : ""}
                  {entry.detail || "（无摘要）"}
                  {` · 操作者 ${entry.actor_email}`}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
