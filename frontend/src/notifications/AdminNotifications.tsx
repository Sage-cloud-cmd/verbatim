import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "../components/Dialog";
import { BellIcon } from "../design/icons";
import { fetchNotifications, readNotifications, type Notifications } from "../api/notifications";
import { asrEngineName, eventTask, failureReason, providerName } from "./presentation";
import { NotificationTrigger } from "./NotificationTrigger";
import styles from "./notifications.module.css";

function time(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "时间未知" : date.toLocaleString("zh-CN", { hour12: false });
}

/** Mount the polling component only for admins, so ordinary users make no admin requests. */
export function AdminNotifications({ role }: { role?: string | undefined }) {
  return role === "admin" ? <AdminNotificationPanel /> : null;
}

function AdminNotificationPanel() {
  const [data, setData] = useState<Notifications>({ alerts: [], events: [], unread: 0 });
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const request = useRef<AbortController | null>(null);
  const reading = useRef(false);
  const mounted = useRef(true);
  const triggerRef = useRef<HTMLDivElement>(null);
  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const next = await fetchNotifications(controller.signal);
      if (!controller.signal.aborted && mounted.current) {
        setData(next);
        setError("");
      }
    } catch {
      if (!controller.signal.aborted && mounted.current) setError("通知加载失败，请稍后重试。");
    } finally {
      if (!controller.signal.aborted && mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const refreshVisible = () => {
      if (document.visibilityState === "visible" && !reading.current) void refresh();
    };
    refreshVisible();
    const timer = window.setInterval(refreshVisible, 60_000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      mounted.current = false;
      request.current?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [refresh]);

  const openPanel = async () => {
    setOpen(true);
    if (reading.current) return;
    reading.current = true;
    request.current?.abort();
    setLoading(true);
    try {
      const result = await readNotifications();
      if (mounted.current) setData(current => ({ ...current, unread: result.unread }));
      await refresh();
    } catch {
      if (mounted.current) {
        setError("通知已读状态更新失败，请关闭后重试。");
        setLoading(false);
      }
    } finally {
      reading.current = false;
    }
  };

  return <>
    <div ref={triggerRef}>
      <NotificationTrigger role="admin" unread={data.unread} className={styles.trigger}
        badgeClassName={styles.badge} onClick={() => void openPanel()}>
        <BellIcon size={19} />
      </NotificationTrigger>
    </div>
    <Dialog open={open} onOpenChange={next => {
      setOpen(next);
      if (!next) window.requestAnimationFrame(() => triggerRef.current?.querySelector("button")?.focus());
    }} title="通知" size="lg">
      {error ? <p role="alert" className={styles.error}>{error}</p> : null}
      {loading ? <p role="status">正在加载…</p> : null}
      <div className={styles.columns}>
        <section className={styles.section} aria-label="需要处理">
          <h3>需要处理</h3>
          {data.alerts.length === 0 ? <p className={styles.empty}>暂无</p> : data.alerts.map(alert => <article className={styles.item} key={alert.provider}>
            <p>{alert.kind === "credential"
              ? `${providerName(alert.provider)}的 API Key 无效或没有权限，请检查服务器配置。`
              : alert.provider === "dashscope"
                ? "阿里百炼余额不足或免费额度已用完，语音识别已自动改用备用模型。"
                : "硅基流动余额不足，已无法作为备用模型。"}</p>
            {alert.kind === "billing" ? <p>
              <a href={alert.provider === "dashscope" ? "https://bailian.console.aliyun.com/" : "https://cloud.siliconflow.cn/"} target="_blank" rel="noreferrer">前往{providerName(alert.provider)}控制台</a>
              {alert.provider === "dashscope" ? <span className={styles.hint}>充值：阿里云控制台 → 费用与成本 → 充值汇款</span> : null}
            </p> : null}
            <div className={styles.hint}>首次：{time(alert.first_at)}<br />最近：{time(alert.last_at)}<br />受影响任务：{alert.affected}</div>
          </article>)}
        </section>
        <section className={styles.section} aria-label="转录记录">
          <h3>转录记录</h3>
          {data.events.length === 0 ? <p className={styles.empty}>暂无</p> : data.events.map(event => {
            const task = eventTask(event);
            return <article className={styles.item} key={event.task_id}>
              {task.href ? <a href={task.href}>{task.title}</a> : <p>{task.title}</p>}
              <p className={styles.hint}>{time(event.finished_at)} · 用 {asrEngineName(event.engine) || "未知模型"} 转录 · {event.fallbacks.map(fallback => `${providerName(fallback.provider)}：${failureReason(fallback.kind)}`).join("；")}</p>
            </article>;
          })}
        </section>
      </div>
    </Dialog>
  </>;
}
