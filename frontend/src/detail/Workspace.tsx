/**
 * 工作区骨架：左栏（播放器 + 转录）· 分栏手柄 · 右栏（AI）。
 *
 * 只负责版面，不认识任何业务内容——T2/T3 往 `left` 里塞，T4/T5 往 `right` 里塞。
 *
 * 三件事在这里定死，后续批次不要各自再实现一遍：
 *   1. 分栏宽度 32%–58%，指针拖拽 + 键盘 ←/→/Home/End（老实现这一条做对了，保留）
 *   2. 专注模式 = 左栏与手柄一起收到 0，用 grid-template-columns 过渡，
 *      不是 display:none —— 播放器 iframe 不能被卸载
 *   3. ≤820px 单栏，两栏各自记住滚动位置（老实现的行为，保留）
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { cx } from "../lib/cx";
import styles from "./detail.module.css";

export const PANE_MIN = 32;
export const PANE_MAX = 58;
export const PANE_DEFAULT = 43;
/** 与 CSS 的断点严格一致；改一处必须改另一处。 */
export const SINGLE_COLUMN_MAX_WIDTH = 820;

export type MobilePane = "transcript" | "aside";

export function clampPaneSize(value: number): number {
  if (!Number.isFinite(value)) return PANE_DEFAULT;
  return Math.max(PANE_MIN, Math.min(PANE_MAX, value));
}

export interface WorkspaceProps {
  paneSize: number;
  onPaneSize: (percent: number) => void;
  focusMode: boolean;
  mobilePane: MobilePane;
  left: ReactNode;
  right: ReactNode;
}

export function Workspace({
  paneSize,
  onPaneSize,
  focusMode,
  mobilePane,
  left,
  right,
}: WorkspaceProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const leftRef = useRef<HTMLDivElement | null>(null);
  const rightRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  // 拖拽期间的宽度只留在本地：每一帧都写 localStorage 会在一次拖动里产生上百次
  // 同步写盘。松手时才提交一次，键盘调节本来就是离散的，直接提交。
  const [dragSize, setDragSize] = useState<number | null>(null);
  // 单栏时两栏各记各的阅读位置。隐藏那一栏是 display:none，
  // 浏览器不保证还原 scrollTop，所以自己存。
  const savedScroll = useRef<Record<MobilePane, number>>({ transcript: 0, aside: 0 });
  const previousPane = useRef<MobilePane>(mobilePane);

  const size = dragSize ?? paneSize;

  const applyFromPointer = useCallback((clientX: number) => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect?.width) return;
    setDragSize(clampPaneSize(((clientX - rect.left) / rect.width) * 100));
  }, []);

  useEffect(() => {
    if (window.innerWidth > SINGLE_COLUMN_MAX_WIDTH) return;
    const from = previousPane.current;
    if (from !== mobilePane) {
      const leaving = from === "transcript" ? leftRef.current : rightRef.current;
      if (leaving) savedScroll.current[from] = leaving.scrollTop;
      previousPane.current = mobilePane;
    }
    const entering = mobilePane === "transcript" ? leftRef.current : rightRef.current;
    if (!entering) return;
    const target = savedScroll.current[mobilePane];
    entering.scrollTop = target;
    // 显隐两块高度不同的内容会触发滚动范围重算，稳定之后再校一次。
    const timer = window.setTimeout(() => {
      entering.scrollTop = target;
    }, 40);
    return () => window.clearTimeout(timer);
  }, [mobilePane]);

  return (
    <div
      ref={rootRef}
      className={styles.workspace}
      data-focus={focusMode ? "true" : undefined}
      data-pane={mobilePane}
      style={{ "--detail-left-pane": `${size}%` } as CSSProperties}
    >
      <div ref={leftRef} className={cx(styles.pane, styles.paneLeft)} data-pane-role="transcript">
        {left}
      </div>

      <div
        className={styles.divider}
        role="separator"
        aria-orientation="vertical"
        aria-label="调整左右两栏宽度"
        aria-valuenow={Math.round(size)}
        aria-valuemin={PANE_MIN}
        aria-valuemax={PANE_MAX}
        tabIndex={focusMode ? -1 : 0}
        onPointerDown={(event) => {
          if (window.innerWidth <= SINGLE_COLUMN_MAX_WIDTH || focusMode) return;
          dragging.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          document.body.classList.add("vt-resizing");
          applyFromPointer(event.clientX);
        }}
        onPointerMove={(event) => {
          if (dragging.current) applyFromPointer(event.clientX);
        }}
        onPointerUp={(event) => {
          if (!dragging.current) return;
          dragging.current = false;
          document.body.classList.remove("vt-resizing");
          try {
            event.currentTarget.releasePointerCapture(event.pointerId);
          } catch {
            /* 指针可能已经释放 */
          }
          if (dragSize !== null) onPaneSize(dragSize);
          setDragSize(null);
        }}
        onPointerCancel={() => {
          dragging.current = false;
          document.body.classList.remove("vt-resizing");
          // 取消不提交：用户把指针拖出窗口或来了个系统手势，不该被当成一次调整。
          setDragSize(null);
        }}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Home") onPaneSize(PANE_MIN);
          else if (event.key === "End") onPaneSize(PANE_MAX);
          else onPaneSize(clampPaneSize(size + (event.key === "ArrowRight" ? 2 : -2)));
        }}
      />

      <div ref={rightRef} className={cx(styles.pane, styles.paneRight)} data-pane-role="aside">
        {right}
      </div>
    </div>
  );
}
