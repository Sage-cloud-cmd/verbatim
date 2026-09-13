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
import { panePercentAt } from "./panePosition";
import { paneAfterSwipe, swipeIntent } from "./swipe";
import styles from "./detail.module.css";

export const PANE_MIN = 32;
export const PANE_MAX = 58;
/**
 * 左栏默认宽度。
 *
 * 43 → 50：这一页的主线是**边听边读**，左栏装着画面和正文两样东西，右栏只装
 * AI 工作区；43% 下 1280px 窗口左栏只有 537px，画面和正文要分这一点宽度。
 * 对半分之后画面更大、正文一行的字数更接近舒适区，而 AI 那一栏仍有 620px。
 *
 * ⚠ 已经调过分栏的用户不受影响：偏好里有值就用偏好的值，这个常量只是
 * 「从来没调过」时的起点（见 detail/preferences.ts 的 PREFERENCE_DEFAULTS，
 * 两处必须一致）。
 */
export const PANE_DEFAULT = 50;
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
  /** 单栏下左右滑切栏要用它。桌面端不会被调用。 */
  onMobilePane: (pane: MobilePane) => void;
  left: ReactNode;
  right: ReactNode;
}

/**
 * 从 `node` 往上找，看这一次触摸是不是属于某个「自己要横向手势」的元素。
 *
 * 两类：
 *   · `touch-action: none` —— 思维导图画布（单指平移、双指缩放）
 *   · 真的能横向滚的容器 —— 面板头那条 tab 带、代码块、宽表格
 * 命中就不接管这一次滑动。只看**起点**：手指一旦落在画布上，整次拖动都归它。
 */
function ownsHorizontalGesture(node: HTMLElement | null, stop: HTMLElement): boolean {
  let el: HTMLElement | null = node;
  while (el && el !== stop) {
    const style = window.getComputedStyle(el);
    // none = 这个元素自己全权处理手势（思维导图画布）。
    // pan-x = 它要横向平移。两者都不能被切页抢走。
    // pan-y 反而**可以**被我们用：它明说自己只要竖向。
    if (style.touchAction === "none" || style.touchAction.includes("pan-x")) return true;
    if (/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 4) return true;
    el = el.parentElement;
  }
  return false;
}

export function Workspace({
  paneSize,
  onPaneSize,
  focusMode,
  mobilePane,
  onMobilePane,
  left,
  right,
}: WorkspaceProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dividerRef = useRef<HTMLDivElement | null>(null);
  const leftRef = useRef<HTMLDivElement | null>(null);
  const rightRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  /** 单栏下这一次触摸的起点。用来判「是不是一次横滑切页」。 */
  const touch = useRef<{ x: number; y: number; ok: boolean } | null>(null);
  // 拖拽期间的宽度只留在本地：每一帧都写 localStorage 会在一次拖动里产生上百次
  // 同步写盘。松手时才提交一次，键盘调节本来就是离散的，直接提交。
  const [dragSize, setDragSize] = useState<number | null>(null);
  /**
   * 单栏时两栏各记各的阅读位置。隐藏那一栏是 display:none，
   * 浏览器不保证还原 scrollTop，所以自己存。
   *
   * ⚠ 存取的目标必须是**真正在滚的那个元素**。上一版存的是 `.pane`——
   * 而 ≤820px 下 `.pane` 是 `overflow: visible`（见 detail.module.css），
   * 真正的滚动容器是外面这层 `.workspace`。于是「保存」永远存到 0、
   * 「恢复」永远是无操作，而 workspace 的滚动位置原封不动地被带进新的一栏：
   * 实测在正文里滚到 1200 之后切到「AI 工作区」，**直接落在笔记中段，
   * tab 已经在视口上方 887px**——用户以为自己点错了。
   *
   * 修法就是把目标换成 rootRef（那才是滚动容器），并且**新入场的一栏
   * 默认从头开始**：一栏第一次出现时它没有「上次的位置」，0 才是对的。
   */
  const savedScroll = useRef<Record<MobilePane, number>>({ transcript: 0, aside: 0 });
  const previousPane = useRef<MobilePane>(mobilePane);

  const size = dragSize ?? paneSize;

  const applyFromPointer = useCallback((clientX: number) => {
    const root = rootRef.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const style = window.getComputedStyle(root);
    const left = parseFloat(style.paddingLeft) || 0;
    const right = parseFloat(style.paddingRight) || 0;
    const percent = panePercentAt(
      clientX,
      rect.left + root.clientLeft + left,
      root.clientWidth - left - right,
      dividerRef.current?.getBoundingClientRect().width ?? 0,
    );
    if (percent !== null) setDragSize(clampPaneSize(percent));
  }, []);

  useEffect(() => {
    if (window.innerWidth > SINGLE_COLUMN_MAX_WIDTH) return;
    const box = rootRef.current;
    if (!box) return;
    const from = previousPane.current;
    if (from === mobilePane) return;
    savedScroll.current[from] = box.scrollTop;
    previousPane.current = mobilePane;
    const target = savedScroll.current[mobilePane];
    box.scrollTop = target;
    // 显隐两块高度差很大的内容会触发滚动范围重算，稳定之后再校一次，
    // 否则会被旧的 scrollHeight 夹住（切到内容更短的一栏时尤其明显）。
    const timer = window.setTimeout(() => {
      box.scrollTop = target;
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
      /* ── 左右滑切换两栏（≤820px）──────────────────────────────────
       * 顶栏那排按钮在屏幕最上方，读到一半想看笔记得先把拇指举上去。
       * 判据在 ./swipe.ts：位移 ≥60px、横向压过纵向 1.5 倍。
       *
       * ⚠ 起点落在「自己要手势」的元素里就不接管：思维导图画布声明了
       *   touch-action: none（它要单指平移、双指缩放），横向滚动的容器
       *   （面板头的 tab 条）也一样。只看**起点**：手指一旦落在画布上，
       *   这一次拖动从头到尾都属于画布。
       * ⚠ 全程不 preventDefault，被动监听——竖向滚动一个像素都不受影响，
       *   画布自己的 touchmove 也照常收得到。 */
      onTouchStart={(event) => {
        if (window.innerWidth > SINGLE_COLUMN_MAX_WIDTH || event.touches.length !== 1) {
          touch.current = null;
          return;
        }
        const point = event.touches[0];
        if (!point) return;
        touch.current = {
          x: point.clientX,
          y: point.clientY,
          ok: !ownsHorizontalGesture(event.target as HTMLElement | null, event.currentTarget),
        };
      }}
      onTouchEnd={(event) => {
        const start = touch.current;
        touch.current = null;
        if (!start?.ok) return;
        const point = event.changedTouches[0];
        if (!point) return;
        const next = paneAfterSwipe(
          mobilePane,
          swipeIntent(point.clientX - start.x, point.clientY - start.y),
        );
        if (next !== mobilePane) onMobilePane(next);
      }}
      onTouchCancel={() => {
        touch.current = null;
      }}
    >
      <div ref={leftRef} className={cx(styles.pane, styles.paneLeft)} data-pane-role="transcript">
        {left}
      </div>

      <div
        ref={dividerRef}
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
