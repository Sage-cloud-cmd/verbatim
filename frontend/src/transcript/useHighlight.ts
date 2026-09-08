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
 *   · **每一拍（4Hz）**：一次 O(log n) 二分找下标；下标没变就只更新一个 CSS
 *     变量（段落内的播放进度）。不查 DOM、不动 React。
 *   · **只有下标真的变了**（正常语速下 < 0.5 次/秒）：两次 querySelector +
 *     四个属性写入（离开的句子/段落各一，进入的句子/段落各一）。
 *
 * 高亮状态刻意存成 **DOM 属性**而不是 React state：`data-active` 是 React
 * 完全不知道的属性，因此后续任何一次重渲染（轮询、译文回填）都不会把它擦掉；
 * 只有当 React 真的换掉了节点本身（段落断点变了）才需要 `reapply()` 补一次。
 */
import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";

import { usePlayback } from "../detail/playback";
import { findSegmentAt } from "./grouping";

/** 用户自己滚了之后，暂停自动跟随的时长。 */
const FOLLOW_SUSPEND_MS = 5000;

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
}

export interface HighlightOptions {
  /** 转录正文的根节点。所有查询都限定在它内部。 */
  rootRef: RefObject<HTMLElement | null>;
  /** 每句的开始时间，升序。 */
  starts: readonly number[];
  /** 每句的结束时间，用来算段内进度。 */
  ends: readonly number[];
  /** 自动滚动开关。行内编辑期间必须关掉，否则光标会被滚走。 */
  follow: boolean;
}

export function usePlaybackHighlight({
  rootRef,
  starts,
  ends,
  follow,
}: HighlightOptions): HighlightApi {
  const { subscribePosition } = usePlayback();

  // 时间轴每次渲染都可能是新数组，但订阅只建立一次 —— 放进 ref，
  // 免得每次任务轮询都退订再订阅一遍。
  const timeline = useRef({ starts, ends });
  timeline.current = { starts, ends };
  const followRef = useRef(follow);
  followRef.current = follow;

  const index = useRef(-1);
  const sentence = useRef<HTMLElement | null>(null);
  const paragraph = useRef<HTMLElement | null>(null);
  /** 用户手动滚动的时刻。在这之后的一小段时间里不抢滚动条。 */
  const userScrolledAt = useRef(0);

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
      if (scroll && followRef.current && Date.now() - userScrolledAt.current > FOLLOW_SUSPEND_MS) {
        // block:'nearest' —— 已经在视野里就一动不动，不跟正在阅读的用户抢滚动条。
        // 页面不可见时 rAF 不跑，smooth 滚动会一直挂着，所以退回瞬时。
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        node.scrollIntoView({
          block: "nearest",
          inline: "nearest",
          behavior: reduced || document.hidden ? "auto" : "smooth",
        });
      }
      return true;
    },
    [rootRef],
  );

  const moveTo = useCallback(
    (next: number, scroll: boolean) => {
      if (next === index.current) return;
      detach();
      index.current = next;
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

  useEffect(() => {
    // 订阅一次，活到组件卸载。subscribePosition 在订阅那一刻若已有已知位置
    // 会立即回调一次，所以刷新页面后高亮不必空等到下一个 tick。
    return subscribePosition((seconds) => {
      const next = findSegmentAt(timeline.current.starts, seconds);
      moveTo(next, true);
      paintProgress(seconds);
    });
  }, [subscribePosition, moveTo, paintProgress]);

  useEffect(() => {
    // 用输入事件而不是 scroll 事件判断「用户在滚」：我们自己的
    // scrollIntoView 也会产生 scroll 事件，用它会把自动跟随自己关掉。
    const note = () => {
      userScrolledAt.current = Date.now();
    };
    window.addEventListener("wheel", note, { passive: true, capture: true });
    window.addEventListener("touchmove", note, { passive: true, capture: true });
    return () => {
      window.removeEventListener("wheel", note, { capture: true });
      window.removeEventListener("touchmove", note, { capture: true });
    };
  }, []);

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
    attach(false);
  }, [attach]);

  // ⚠ 必须 memo。返回一个新对象字面量会让调用方每次渲染都拿到新身份，
  // 于是依赖它的 useCallback 全部失效，最终 125 个 memo 段落跟着一起重渲染。
  return useMemo(
    () => ({ setActive, current, reapply }),
    [setActive, current, reapply],
  );
}
