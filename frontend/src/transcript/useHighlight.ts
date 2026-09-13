/**
 * 播放跟随高亮 —— 全篇**唯一**允许绕过 React 直接改 DOM 的地方。
 *
 * 为什么必须绕过：
 *   播放位置每秒更新 4 次（本地媒体的 timeupdate，YouTube 的 500ms 轮询）。
 *   把它接进 React state，就是一条上千段的转录**每秒重渲染 4 次**。
 *   T2 为此把位置做成了发布/订阅（playback.tsx 的 subscribePosition），
 *   明确交代「由订阅者自己决定改哪一个 DOM 节点」。这里就是那个订阅者。
 *
 * 老实现（static/detail.js 的 highlightSegment，已删除；审计 H5）每次 timeupdate 都做
 * 两次全量查询 —— `$$('#segments .sent')` + `$$('#segments .para')`，
 * 然后对每一个节点 `classList.toggle`。1000 条转录、约 8 次/秒，
 * 就是每秒一万六千次 classList 操作。
 *
 * 这里把工作量拆成两档：
 *   · **每一帧**：一次 O(log n) 二分找下标；下标没变就只更新一个 CSS
 *     变量（段落内的播放进度）。不查 DOM、不动 React。
 *   · **只有下标真的变了**（正常语速下 < 1 次/秒）：两次 querySelector +
 *     四个属性写入（离开的句子/段落各一，进入的句子/段落各一）。
 *
 * 高亮状态刻意存成 **DOM 属性**而不是 React state：`data-active` 是 React
 * 完全不知道的属性，因此后续任何一次重渲染（轮询、译文回填）都不会把它擦掉；
 * 只有当 React 真的换掉了节点本身（段落断点变了）才需要 `reapply()` 补一次。
 *
 * ── 跟随滚动的三条规则在 ./follow.ts ─────────────────────────────────
 *
 * 让位判据、锚点算法、插值全是纯函数，放在 follow.ts 里并有单测。
 * 本文件只负责把它们接到真实 DOM 上：找到滚动容器、听它的 `scroll`、
 * 把「这一次是不是我自己滚的」交给 gate 判断。
 *
 * ⚠ 监听的是**滚动容器的 scroll**，不是 window 的 wheel/touchmove。
 *   后者听不见拖滚动条与键盘翻页（实测：拖一次滚动条 526ms 后就被抢回去了），
 *   而 scroll 事件三种输入都会产生。代价是自滚也会产生 scroll，
 *   那正是 createFollowGate 要解决的事。
 *
 * ⚠ 让位之后**没有任何定时器**会把跟随收回来。恢复只有用户自己按那颗
 *   「回到正在播的这一句」（或 `.` 键）。旧实现 5 秒一到就一次跳 540px，
 *   而用户此刻多半正读到一半。
 */
import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";

import { usePlayback } from "../detail/playback";
import { createFollowGate, extrapolatePosition, followScrollTop } from "./follow";
import { findSegmentAt } from "./grouping";

export interface HighlightApi {
  /**
   * 立刻把高亮钉在某一句上。
   *
   * 点句跳转时调用：播放器回报新位置最多要 250ms，等它就会出现「点了一下，
   * 半秒后才亮」的空窗。
   */
  setActive: (index: number) => void;
  /** 当前高亮的片段下标，-1 = 还没开始。 */
  current: () => number;
  /**
   * 段落 DOM 被 React 换掉之后重新贴一次高亮。
   * 调用方在「渲染出来的段落集合变了」时调它，不必每次渲染都调。
   */
  reapply: () => void;
  /**
   * 回到正在播的这一句：把它滚到锚点上。
   * 返回 false 表示此刻还没有活动句（没开始播）。
   */
  scrollToActive: () => boolean;
}

export interface HighlightOptions {
  /** 转录正文的根节点。所有查询都限定在它内部。 */
  rootRef: RefObject<HTMLElement | null>;
  /** 每句的开始时间，升序。 */
  starts: readonly number[];
  /** 每句的结束时间，用来算段内进度。 */
  ends: readonly number[];
  /**
   * 此刻跟随是否生效。行内编辑期间必须关掉（否则光标会被滚走）；
   * 用户已让位、或用户在 ⋯ 菜单里关掉了跟随开关时也是 false。
   */
  follow: boolean;
  /** 检测到**用户**滚动。调用方据此进入让位态并露出「回到正在播的这一句」。 */
  onUserScroll?: (() => void) | undefined;
  /**
   * 高亮走进了某一句。调用方用它把折叠的段落展开——否则跟随会把一句
   * 被 max-height 裁掉的话「滚到眼前」，而屏幕上什么都看不见。
   * 搜索路径早就有这一步（revealSegment 会 onExpand），跟随路径漏了。
   */
  onEnter?: ((index: number) => void) | undefined;
}

/**
 * 找到 `node` 最近的可滚动祖先。找不到就退回文档滚动元素。
 *
 * 导出是因为「三个 tab 各记各的滚动位置」（TranscriptPanel）必须找的是
 * **同一个**容器：两栏版面下它是面板的滚动区，≤820px 单栏下它是整个工作区。
 * 两处各写一份判断，就会出现「桌面记住了、手机没记住」这种只在一种版面下
 * 复现的毛病。
 */
export function scrollParent(node: HTMLElement | null): HTMLElement | null {
  let el: HTMLElement | null = node?.parentElement ?? null;
  while (el && el !== document.body) {
    const style = window.getComputedStyle(el);
    if (/(auto|scroll|overlay)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 4) {
      return el;
    }
    el = el.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

export function usePlaybackHighlight({
  rootRef,
  starts,
  ends,
  follow,
  onUserScroll,
  onEnter,
}: HighlightOptions): HighlightApi {
  const { subscribePosition } = usePlayback();

  // 时间轴每次渲染都可能是新数组，但订阅只建立一次 —— 放进 ref，
  // 免得每次任务轮询都退订再订阅一遍。
  const timeline = useRef({ starts, ends });
  timeline.current = { starts, ends };
  const followRef = useRef(follow);
  followRef.current = follow;
  const notifyScroll = useRef(onUserScroll);
  notifyScroll.current = onUserScroll;
  const notifyEnter = useRef(onEnter);
  notifyEnter.current = onEnter;

  const index = useRef(-1);
  const sentence = useRef<HTMLElement | null>(null);
  const paragraph = useRef<HTMLElement | null>(null);
  const gate = useRef(createFollowGate());
  const scroller = useRef<HTMLElement | null>(null);

  const detach = useCallback(() => {
    if (sentence.current) {
      sentence.current.removeAttribute("data-active");
      sentence.current = null;
    }
    if (paragraph.current) {
      paragraph.current.removeAttribute("data-active");
      paragraph.current.removeAttribute("aria-current");
      paragraph.current.style.removeProperty("--playback-progress");
      paragraph.current = null;
    }
  }, []);

  /**
   * 把活动句滚到锚点。返回是否真的滚了。
   *
   * `force` = 用户按了「回到正在播的这一句」：这时哪怕它已经在中段也要滚，
   * 因为用户按这颗按钮的意思是「把它摆回我习惯的位置」。
   */
  const scrollActiveIntoAnchor = useCallback((node: HTMLElement, force: boolean) => {
    const box = scroller.current;
    if (!box) return false;
    const boxRect = box.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    const next = force
      ? Math.max(
          0,
          Math.round(box.scrollTop + (rect.top - boxRect.top) - box.clientHeight / 3),
        )
      : followScrollTop({
          scrollTop: box.scrollTop,
          viewHeight: box.clientHeight,
          segTop: rect.top - boxRect.top,
          segBottom: rect.bottom - boxRect.top,
          maxScrollTop: box.scrollHeight - box.clientHeight,
        });
    if (next === null) return false;
    gate.current.markSelfScroll(Date.now(), next);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollTo({
      top: next,
      behavior: reduced || document.hidden ? "auto" : "smooth",
    });
    return true;
  }, []);

  /** 把 `index.current` 对应的节点找出来并贴上高亮。返回是否找到了。 */
  const attach = useCallback(
    (scroll: boolean) => {
      const root = rootRef.current;
      if (!root || index.current < 0) return false;
      // 唯一的两次 DOM 查询，只在下标变化时发生。
      const node = root.querySelector<HTMLElement>(`[data-seg="${index.current}"]`);
      if (!node) return false;
      node.setAttribute("data-active", "true");
      sentence.current = node;
      const para = node.closest<HTMLElement>("[data-para]");
      if (para) {
        para.setAttribute("data-active", "true");
        // location 而不是 true：这是「阅读位置」，不是「当前页」。
        para.setAttribute("aria-current", "location");
        paragraph.current = para;
      }
      if (scroll && followRef.current) {
        scrollActiveIntoAnchor(node, false);
      }
      return true;
    },
    [rootRef, scrollActiveIntoAnchor],
  );

  const moveTo = useCallback(
    (next: number, scroll: boolean) => {
      if (next === index.current) return;
      detach();
      index.current = next;
      // 折叠段落里的句子被 max-height 裁掉了，先请调用方展开再滚。
      // 展开是 React 的事，这一帧还看不到结果，所以下一次 reapply() 会补一次滚。
      if (next >= 0 && scroll && followRef.current) notifyEnter.current?.(next);
      attach(scroll);
    },
    [attach, detach],
  );

  /** 段内进度（0–1）。段落上那条时间轨靠它推进。 */
  const paintProgress = useCallback((seconds: number) => {
    const para = paragraph.current;
    if (!para) return;
    const { starts: s, ends: e } = timeline.current;
    const at = index.current;
    const from = s[at] ?? 0;
    const to = Math.max(from + 0.2, e[at] ?? from + 1);
    const progress = Math.max(0, Math.min(1, (seconds - from) / (to - from)));
    para.style.setProperty("--playback-progress", progress.toFixed(3));
  }, []);

  /* ── 位置订阅 + rAF 插值 ─────────────────────────────────────────────
   *
   * 播放器每 250ms 上报一次（本地媒体）或 500ms 一次（YouTube 轮询）。
   * 只用上报值，「这一句真的开始了」到「它亮起来」的滞后中位实测 166ms——
   * 那全部是量化误差。这里在两次上报之间按 `位置 + 已过时间 × 速率` 推，
   * 把滞后压到一帧。速率由播放器如实上报（暂停时是 0），所以暂停之后
   * 高亮不会自己往前爬。
   */
  const base = useRef({ seconds: 0, at: 0, rate: 0 });

  useEffect(() => {
    let raf = 0;
    const paint = (seconds: number) => {
      const next = findSegmentAt(timeline.current.starts, seconds);
      moveTo(next, true);
      paintProgress(seconds);
    };
    const tick = () => {
      const { seconds, at, rate } = base.current;
      if (rate > 0) paint(extrapolatePosition(seconds, Date.now() - at, rate));
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    // 订阅一次，活到组件卸载。subscribePosition 在订阅那一刻若已有已知位置
    // 会立即回调一次，所以刷新页面后高亮不必空等到下一个 tick。
    const stop = subscribePosition((seconds, rate = 0) => {
      base.current = { seconds, at: Date.now(), rate };
      paint(seconds);
    });
    return () => {
      window.cancelAnimationFrame(raf);
      stop();
    };
  }, [subscribePosition, moveTo, paintProgress]);

  /* ── 用户滚动 = 让位 ─────────────────────────────────────────────── */
  useEffect(() => {
    const box = scrollParent(rootRef.current);
    scroller.current = box;
    if (!box) return;
    const target: EventTarget = box === document.scrollingElement ? window : box;
    const onScroll = () => {
      if (!gate.current.isUserScroll(Date.now(), box.scrollTop)) return;
      // 跟随本来就没开着时不必再喊一次「用户滚了」——那会让「回到正在播的
      // 这一句」在用户根本没打开跟随时也一直亮着。
      if (followRef.current) notifyScroll.current?.();
    };
    target.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      target.removeEventListener("scroll", onScroll);
      gate.current.reset();
    };
    // rootRef 是稳定的 ref 对象；重新找滚动容器只需要在挂载时做一次。
    // 单栏/两栏切换会换掉滚动容器，那条路由 Workspace 的 key 触发重挂。
  }, [rootRef]);

  const setActive = useCallback(
    (next: number) => {
      // 点句跳转：立刻高亮，但不要再滚一次 —— 用户刚点的那一句就在他眼皮底下。
      moveTo(next, false);
    },
    [moveTo],
  );

  const current = useCallback(() => index.current, []);

  const reapply = useCallback(() => {
    // React 换掉了节点，旧引用已经不在文档里了，直接丢掉重新找。
    sentence.current = null;
    paragraph.current = null;
    attach(followRef.current);
  }, [attach]);

  const scrollToActive = useCallback(() => {
    const root = rootRef.current;
    if (!root || index.current < 0) return false;
    notifyEnter.current?.(index.current);
    const node = root.querySelector<HTMLElement>(`[data-seg="${index.current}"]`);
    if (!node) return false;
    scrollActiveIntoAnchor(node, true);
    return true;
  }, [rootRef, scrollActiveIntoAnchor]);

  // ⚠ 必须 memo。返回一个新对象字面量会让调用方每次渲染都拿到新身份，
  // 于是依赖它的 useCallback 全部失效，最终 125 个 memo 段落跟着一起重渲染。
  return useMemo(
    () => ({ setActive, current, reapply, scrollToActive }),
    [setActive, current, reapply, scrollToActive],
  );
}
