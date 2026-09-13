/**
 * 画面与转录之间的那道接缝。
 *
 * 它替掉的是原来那一行「[收起视频] + 一句说明」的控制条。两处理由：
 *   1. 一颗按钮只能在「全开 / 全收」之间二选一，而用户真正想调的是
 *      「画面占多少、文字占多少」——那是一条连续的量，手柄才说得清。
 *   2. 那行控制条恒定占着一整行高度，为的是承载一句谁都只看一次的说明。
 *      接缝把控制区压进卡片的下边缘：不看它时它只是一条边，要用时它就是把手。
 *
 * 一个控件承担两件事，靠的是「拖 vs 点」而不是两颗按钮：
 *   拖  → 连续改高度，松手落盘（vt-player-height）
 *   点  → 折叠开关，走 collapse.ts 那条 user-toggle 路径（vt-player-collapsed）
 * 判据是指针总位移，见 seam.ts 的 isClick。
 *
 * 无障碍：它是 role="separator" 的可聚焦分隔条（与左右分栏手柄同一套语义），
 * ↑/↓ 调高度、Home 收起、End 拉到最高、Enter/空格 折叠开关。
 * aria-valuenow 在收起时报 0：收起是这条量程上真实可达的一端（Home 就到那里），
 * 因此 valuemin 取 0 而不是 SEAM_MIN。
 *
 * ── 两种状态，两副长相（本次改造）────────────────────────────────────
 *
 * 上一版在这条 20px 的窄带右端另钉了一颗 24px 的折叠按钮。用户的话是
 * 「挤，而且像后加上去的」——问题不在按钮画得好不好，在于**同一件事有了两个
 * 控件**：整条接缝本来就已经「点一下 = 折叠开关」（判据 SEAM_CLICK_SLOP），
 * 那颗按钮做的是它已经在做的事，代价是这条本该只有一条边那么厚的缝被撑成
 * 一行控件条，右端还多出一个跟左右都不对齐的小方块。
 *
 * 现在按状态分成两副长相，两副都只有这一个元素：
 *
 *   展开时  视觉只有 10px —— 卡片到视频下沿就收住。抓手静息**完全不画**，
 *           指针移进来（此刻光标已是 row-resize）才淡入，键盘聚焦与拖拽期间
 *           同样显形。这与左右分栏手柄 .divider::after 是同一套处理：
 *           两个手柄必须读起来是一家人，否则用户要学两次。
 *           触屏没有 hover，所以 @media (hover: none) 里它恒显——
 *           「靠 hover 才显形」在触屏上等于「永远看不见」。
 *   收起时  卡片只剩这条缝，它必须自己说清楚「这里是被收起来的视频」。
 *           于是换成一行看得见的字：⌄ 视频。任何指针、任何时刻都在，
 *           点它、按回车、往下拖，三条路都会把画面展开。
 *
 * 折叠入口因此少了一个控件、多了一份可发现性：整条缝就是那个入口，
 * 而它在收起时会自报家门。
 */
import { useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

import { ChevronDownIcon, ChevronUpIcon } from "../design/icons";
import {
  heightFromPointer,
  isClick,
  SEAM_MAX,
  SEAM_STEP,
  shouldCollapse,
  stepHeight,
} from "./seam";
import styles from "./player.module.css";

/** 与 detail/Workspace.tsx 的断点严格一致；改一处必须改另一处。 */
const SINGLE_COLUMN_MAX_WIDTH = 820;

export interface PlayerSeamProps {
  /** 此刻画面是不是收着的（含拖拽中的即时判断）。 */
  collapsed: boolean;
  /** 此刻的高度百分比（拖拽中是即时值）。 */
  height: number;
  /**
   * 这条量程真正的上界（见 seam.ts 的 maxUsefulHeight）。
   * 画面到自然高度就到顶了，再往下拖只会改一个看不见效果的偏好。
   */
  max?: number | undefined;
  /** 拖拽中的即时高度；传 null = 本次拖拽结束，回到偏好值。 */
  onPreview: (percent: number | null) => void;
  /** 落盘：把高度和折叠一起定下来。 */
  onCommit: (percent: number, collapsed: boolean) => void;
  /** 点一下（不是拖）= 折叠开关。 */
  onToggle: () => void;
  /** 左栏。百分比是相对它的可视高度算的。 */
  paneRef: RefObject<HTMLElement | null>;
}

export function PlayerSeam({
  collapsed,
  height,
  max = SEAM_MAX,
  onPreview,
  onCommit,
  onToggle,
  paneRef,
}: PlayerSeamProps) {
  /**
   * 本次按压的起点与最新值。放在 ref 里：每一帧都进 state 只会白白多一次提交。
   * `draggable` 记的是**按下那一刻**能不能拖：单栏布局下左栏高度由内容决定，
   * 「占左栏百分之几」没有参照物，此时接缝只当折叠开关用。
   */
  const press = useRef<
    { id: number; x: number; y: number; percent: number; draggable: boolean } | null
  >(null);

  const percentAt = (clientY: number): number => {
    const rect = paneRef.current?.getBoundingClientRect();
    if (!rect) return height;
    return heightFromPointer(clientY, rect.top, rect.height, max);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // 触屏上这条缝拖不动（单栏布局里「占左栏百分之几」没有参照物），
    // 于是它只是一个折叠开关——长相也跟着换成一枚 v 形，见 render。
    const draggable =
      window.innerWidth > SINGLE_COLUMN_MAX_WIDTH && event.pointerType !== "touch";
    press.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      percent: percentAt(event.clientY),
      draggable,
    };
    if (!draggable) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.classList.add("vt-resizing-row");
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = press.current;
    if (!state || !state.draggable || state.id !== event.pointerId) return;
    state.percent = percentAt(event.clientY);
    onPreview(state.percent);
  };

  const finish = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const state = press.current;
    if (!state || state.id !== event.pointerId) return;
    press.current = null;
    if (state.draggable) {
      document.body.classList.remove("vt-resizing-row");
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        /* 指针可能已经释放 */
      }
      onPreview(null);
    }
    if (!commit) return; // 取消（拖出窗口 / 系统手势）不算一次调整
    if (isClick(event.clientX - state.x, event.clientY - state.y)) {
      onToggle();
      return;
    }
    // 拖不了的布局里，一次划动不该被当成「你想收起画面」。
    if (state.draggable) onCommit(state.percent, shouldCollapse(state.percent));
  };

  return (
    <div
      className={styles.seam}
      data-collapsed={collapsed ? "true" : undefined}
      role="separator"
      aria-orientation="horizontal"
      /* 折叠开关没有自己的按钮了，那它必须写在这条缝的名字里——
         否则读屏用户只知道这里能调高度，不知道回车会把画面收起来。 */
      aria-label="调整视频高度；回车收起或展开视频"
      aria-valuenow={collapsed ? 0 : Math.round(height)}
      aria-valuemin={0}
      aria-valuemax={Math.round(max)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onToggle();
          return;
        }
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        // 不让它冒到正文的段落导航去：那里 ↑/↓ 是换句。
        event.stopPropagation();
        if (event.key === "Home") {
          onCommit(height, true);
          return;
        }
        if (event.key === "End") {
          onCommit(max, false);
          return;
        }
        onCommit(
          stepHeight(height, event.key === "ArrowDown" ? SEAM_STEP : -SEAM_STEP, max),
          false,
        );
      }}
    >
      {collapsed ? (
        /* 收起时卡片只剩这条缝。没有这行字它就是一条谁也不敢碰的神秘细边，
           所以这里不做任何「悬停才出现」的处理：图标与「视频」二字恒显。
           名字由外层的 aria-label 统一承担，这里只是它的视觉形态。 */
        <span className={styles.seamReveal} aria-hidden="true">
          <ChevronDownIcon size={14} />
          视频
        </span>
      ) : (
        <>
          {/* 两副抓手，同一个元素上按指针类型二选一（CSS 的 pointer: coarse 切换）。

              细指针：卡片下沿正中那颗描边小药丸。它既是「可以抓」的写法，
              也是卡片的下收口（画面到此为止）。

              粗指针：药丸在触屏上是**假承诺**。触屏拖不动这条缝（单栏下
              「占左栏百分之几」没有参照物，pointerType==='touch' 时 draggable
              为 false），一颗看起来能抓的药丸只会让人拖了三次然后放弃。
              换成一枚 v 形：它说的是「点一下收起画面」，而那正是这里唯一
              做得到的动作。 */}
          <span className={styles.seamGrip} aria-hidden="true" />
          <span className={styles.seamFold} aria-hidden="true">
            <ChevronUpIcon size={16} />
          </span>
        </>
      )}
    </div>
  );
}
