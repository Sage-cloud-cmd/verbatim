import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, m } from "motion/react";

import { popIn } from "../design/motion";
import { cx } from "../lib/cx";
import styles from "./Toast.module.css";

export type ToastVariant = "success" | "error" | "warning" | "info";

/** toast 上唯一那一颗次级动作。 */
export interface ToastAction {
  /** 按钮文案。是动词短语（「打开任务」「撤销」），不是「确定」。 */
  label: string;
  /** 点了先跑这个，再关掉这条 toast。 */
  onClick: () => void;
}

export interface ToastOptions {
  title: ReactNode;
  description?: ReactNode | undefined;
  variant?: ToastVariant | undefined;
  /** 毫秒。传 0 表示不自动消失（只能手动关闭）。 */
  duration?: number | undefined;
  /**
   * 结果通知后面挂的那一颗动作按钮，最多一颗。
   *
   *     toast.show({
   *       title: "已提交转录",
   *       variant: "success",
   *       action: { label: "打开任务", onClick: () => { location.href = href; } },
   *     });
   *
   * 点击后先执行 `onClick`，再自动关闭这条 toast（不需要自己调 dismiss）。
   * 带 action 的 toast 默认停留 ACTION_DURATION 而不是 DEFAULT_DURATION：
   * 「撤销」这类动作 4.2 秒读完再抬手就已经来不及了。需要别的时长照常传 duration。
   */
  action?: ToastAction | undefined;
}

interface ToastRecord extends ToastOptions {
  id: number;
  variant: ToastVariant;
  duration: number;
}

export interface ToastApi {
  show: (options: ToastOptions) => number;
  success: (title: ReactNode, description?: ReactNode) => number;
  error: (title: ReactNode, description?: ReactNode) => number;
  warning: (title: ReactNode, description?: ReactNode) => number;
  info: (title: ReactNode, description?: ReactNode) => number;
  dismiss: (id: number) => void;
  dismissAll: () => void;
}

/** 同屏最多显示几条，其余排队等前面消失后再进场。 */
const MAX_VISIBLE = 3;
const DEFAULT_DURATION = 4200;
/** 带 action 的通知要留出「读完 + 抬手点」的时间，4.2 秒不够。 */
const ACTION_DURATION = 6500;

const ToastContext = createContext<ToastApi | null>(null);

/** 有 Provider 就返回 API，没有则返回 null——供不强制依赖反馈通道的工具使用。 */
export function useToastOptional(): ToastApi | null {
  return useContext(ToastContext);
}

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast 必须在 <ToastProvider> 内使用");
  return api;
}

let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<ToastRecord[]>([]);

  const dismiss = useCallback((id: number) => {
    setQueue((current) => current.filter((item) => item.id !== id));
  }, []);

  const api = useMemo<ToastApi>(() => {
    const show = (options: ToastOptions): number => {
      const id = nextId++;
      setQueue((current) => [
        ...current,
        {
          ...options,
          id,
          variant: options.variant ?? "info",
          duration: options.duration ?? (options.action ? ACTION_DURATION : DEFAULT_DURATION),
        },
      ]);
      return id;
    };
    const shorthand =
      (variant: ToastVariant) =>
      (title: ReactNode, description?: ReactNode): number =>
        show(description === undefined ? { title, variant } : { title, description, variant });
    return {
      show,
      success: shorthand("success"),
      error: shorthand("error"),
      warning: shorthand("warning"),
      info: shorthand("info"),
      dismiss,
      dismissAll: () => setQueue([]),
    };
  }, [dismiss]);

  const visible = queue.slice(0, MAX_VISIBLE);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastViewport items={visible} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

function ToastViewport({
  items,
  onDismiss,
}: {
  items: ToastRecord[];
  onDismiss: (id: number) => void;
}) {
  // SSR / 测试环境下没有 document 时不渲染。
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className={styles.viewport} role="region" aria-label="通知">
      <AnimatePresence initial={false}>
        {items.map((item) => (
          <ToastItem key={item.id} record={item} onDismiss={onDismiss} />
        ))}
      </AnimatePresence>
    </div>,
    document.body,
  );
}

function ToastItem({
  record,
  onDismiss,
}: {
  record: ToastRecord;
  onDismiss: (id: number) => void;
}) {
  const [paused, setPaused] = useState(false);
  const remaining = useRef(record.duration);
  const startedAt = useRef(0);

  useEffect(() => {
    if (record.duration <= 0 || paused) return;
    startedAt.current = Date.now();
    const timer = window.setTimeout(() => onDismiss(record.id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      // 悬停暂停后恢复时接着倒计时，而不是从头再来。
      remaining.current = Math.max(600, remaining.current - (Date.now() - startedAt.current));
    };
  }, [record.duration, record.id, paused, onDismiss]);

  return (
    <m.div
      variants={popIn}
      initial="hidden"
      animate="visible"
      exit="exit"
      className={cx(styles.toast, styles[record.variant])}
      // 失败必须打断读屏，其余顺次播报。
      role={record.variant === "error" ? "alert" : "status"}
      aria-live={record.variant === "error" ? "assertive" : "polite"}
      /*
       * 悬停暂停用 pointermove 而不是 mouseenter 触发，理由是「意图」不同：
       *   · 鼠标移到卡片上 = 想读它 → 必须暂停（这条行为是对的，保留）
       *   · 卡片自己弹到静止不动的鼠标底下 = 用户根本没打算读它
       * mouseenter 两种情况都会触发，于是第二种会把倒计时无限期挂起——
       * 卡片改到右下角前，点顶栏「导出」正好是这个场景。pointermove 只在
       * 指针真的在卡片上动过时才暂停，静止的指针不会挂住计时器。
       */
      onPointerMove={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      // 键盘用户走焦点：Tab 到关闭按钮上时同样不能让它消失。
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      <span className={styles.icon} aria-hidden="true">
        <ToastIcon variant={record.variant} />
      </span>
      <div className={styles.body}>
        <div className={styles.title}>{record.title}</div>
        {record.description !== undefined && record.description !== null ? (
          <div className={styles.description}>{record.description}</div>
        ) : null}
        {record.action ? (
          /* 动作跟着通知一起消失，所以点完必须立刻把这条关掉——
             留着它只会让人怀疑「刚才那下到底点没点上」。 */
          <button
            type="button"
            className={styles.action}
            onClick={() => {
              record.action?.onClick();
              onDismiss(record.id);
            }}
          >
            {record.action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className={styles.close}
        aria-label="关闭通知"
        onClick={() => onDismiss(record.id)}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path
            d="M3.5 3.5l7 7m0-7l-7 7"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </m.div>
  );
}

function ToastIcon({ variant }: { variant: ToastVariant }) {
  const common = {
    width: 12,
    height: 12,
    viewBox: "0 0 12 12",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (variant === "success") {
    return (
      <svg {...common}>
        <path d="M2 6.4l2.6 2.6L10 3.4" />
      </svg>
    );
  }
  if (variant === "error") {
    return (
      <svg {...common}>
        <path d="M3 3l6 6M9 3l-6 6" />
      </svg>
    );
  }
  if (variant === "warning") {
    return (
      <svg {...common}>
        <path d="M6 2.6v4" />
        <path d="M6 9.2h.01" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M6 5.4v4" />
      <path d="M6 2.9h.01" />
    </svg>
  );
}
