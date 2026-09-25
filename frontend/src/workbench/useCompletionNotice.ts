/**
 * 「完成时通知我」。
 *
 * 老工作台有这个功能（static/app.js 的进度浮层里那个按钮，已删除），新工作台漏掉了。
 * 这里补回来，并且**沿用老代码的偏好键 `vt-notify-done`**：两套页面在同一个
 * 域名下共享 localStorage，各存各的键就会出现「在旧版关掉、新版照样弹」。
 * 键值也沿用老代码的 'on' / 'off' 语义（没有这个键 = 没关过，视为允许）。
 *
 * 真正决定弹不弹的是两件事的**与**：
 *   1. 浏览器授权（Notification.permission === "granted"）
 *   2. 用户自己的偏好（localStorage 不是 'off'）
 * 缺一不可，所以默认状态其实是关的——权限默认是 "default"，不主动弹框，
 * 只有用户点了开关才申请。这一条也照搬老代码：进页面就弹权限请求是骚扰。
 *
 * 「被拒绝」必须说清楚：permission === "denied" 之后 `requestPermission()`
 * 在所有主流浏览器里都会立刻 resolve 成 "denied" 且不显示任何界面，
 * 再点一次仍然什么都不发生。所以拒绝之后开关直接变成不可点 + 一句说明，
 * 而不是留一个点了没反应的按钮反复申请。
 *
 * ⚠ 开关状态和「跃迁检测」拆成两个 hook，不是为了好看：
 * 任务列表默认**不在后台标签页轮询**（TanStack Query 的
 * `refetchIntervalInBackground` 默认为 false，窗口失焦就停表）。而这个功能只在
 * 用户不在页面上时才推送——两件事叠在一起，通知永远不会发出来。真实浏览器验证
 * 里就是这么翻车的：服务端已经 success 了，前台一看列表还停在「转录中」。
 * 所以开关状态必须先算出来，交给 `useTaskList` 决定要不要在后台继续轮询，
 * 之后才轮到跃迁检测。这个顺序不能倒过来。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";

import { taskPath } from "../app/navigation";

import { isActive, type TaskSummary } from "../api/tasks";

/** 与 static/app.js 的 NOTIFY_KEY 完全相同。改这里等于把新旧页面的偏好拆散。 */
export const NOTIFY_KEY = "vt-notify-done";

/** unsupported：浏览器没有 Notification；denied：被浏览器挡住，不能再申请。 */
export type NoticeState = "unsupported" | "denied" | "on" | "off";

export interface CompletionNotice {
  state: NoticeState;
  /** 用户点开关。返回切换后的状态，调用方据此给反馈。 */
  toggle: () => Promise<NoticeState>;
}

function supported(): boolean {
  return typeof window !== "undefined" && typeof window.Notification === "function";
}

/** 隐私模式下 localStorage 的读写都可能直接抛异常，两边都要兜住。 */
function wanted(): boolean {
  try {
    return window.localStorage.getItem(NOTIFY_KEY) !== "off";
  } catch {
    return true;
  }
}

function remember(on: boolean): void {
  try {
    window.localStorage.setItem(NOTIFY_KEY, on ? "on" : "off");
  } catch {
    /* 存不下就只在本次会话内生效，不影响通知本身。 */
  }
}

function resolveState(permission: NotificationPermission, allowed: boolean): NoticeState {
  if (!supported()) return "unsupported";
  if (permission === "denied") return "denied";
  return permission === "granted" && allowed ? "on" : "off";
}

const DONE_TITLE: Record<"success" | "failed", string> = {
  success: "转录完成",
  failed: "转录失败",
};

function notify(task: TaskSummary, status: "success" | "failed", open: (path: string) => void): void {
  try {
    const note = new Notification(DONE_TITLE[status], {
      // 通知里必须有「是哪一条」和「结果怎样」，否则用户还得回来自己找。
      body:
        status === "failed"
          ? `${task.title}${task.error ? ` · ${task.error}` : ""}`
          : task.title,
      icon: "/static/favicon.svg",
      // 同一条任务只占一格：轮询重复或多标签页同时在跑都不会刷屏。
      tag: `vt-task-${task.id}`,
    });
    note.addEventListener("click", () => {
      window.focus();
      open(taskPath(task.id));
      note.close();
    });
  } catch {
    /* 系统策略（专注模式、企业策略）会让构造函数直接抛，静默即可，不影响页面。 */
  }
}

export function useCompletionNotice(): CompletionNotice {
  const [permission, setPermission] = useState<NotificationPermission>(() =>
    supported() ? Notification.permission : "denied",
  );
  const [allowed, setAllowed] = useState<boolean>(() => wanted());

  const state = resolveState(permission, allowed);

  const toggle = useCallback(async (): Promise<NoticeState> => {
    if (!supported()) return "unsupported";
    if (Notification.permission === "denied") {
      setPermission("denied");
      return "denied";
    }
    if (state === "on") {
      remember(false);
      setAllowed(false);
      return "off";
    }
    if (Notification.permission !== "granted") {
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result !== "granted") {
        // 用户在弹框里点了「阻止」：记成关，下次不再自动申请。
        remember(false);
        setAllowed(false);
        return result === "denied" ? "denied" : "off";
      }
    }
    remember(true);
    setAllowed(true);
    return "on";
  }, [state]);

  return { state, toggle };
}

/**
 * 状态跃迁检测：只认「上一轮还在跑、这一轮落定了」。
 *
 * 首次拿到列表时没有上一轮，不会把历史任务补发一遍。
 * `enabled` 关掉时仍然记录快照，这样中途打开开关不会把之前积压的任务一次性补发。
 */
export function useNotifyOnFinish(tasks: TaskSummary[] | undefined, enabled: boolean): void {
  const live = useRef(enabled);
  live.current = enabled;
  // 通知可能在用户已经切到别的页面之后才被点，跳转走路由而不是整页刷新。
  const navigate = useNavigate();

  const previous = useRef<Map<string, TaskSummary["status"]> | null>(null);
  useEffect(() => {
    if (!tasks) return;
    const current = new Map(tasks.map((task) => [task.id, task.status]));
    const before = previous.current;
    previous.current = current;
    if (!before || !live.current) return;
    // 页面就在眼前时不推送：用户自己看得见任务变绿，再弹一条系统通知只是噪音。
    // 用 hasFocus 而不只是 visibilityState——窗口没最小化但被别的应用挡住时，
    // visibilityState 仍然是 "visible"，那正是最需要通知的场景。
    const away = document.visibilityState !== "visible" || !document.hasFocus();
    if (!away) return;
    for (const task of tasks) {
      const was = before.get(task.id);
      if (!was || isActive(task)) continue;
      const wasRunning = was === "pending" || was === "processing";
      if (wasRunning && (task.status === "success" || task.status === "failed")) {
        notify(task, task.status, (path) => void navigate(path));
      }
    }
  }, [navigate, tasks]);
}
