/**
 * 思维导图面板（右栏第三个 tab）。
 *
 * ── 与旧版的差别（都是这次要修的东西）──────────────────────────────────
 * 1. **保存串行化**：旧版连拖三个节点会并发三条 PATCH、共用同一个
 *    `expected_mindmap_revision`，后两条必然 409 且被静默吞掉。见 mindmapState.ts。
 * 2. **双指缩放 + touch-action: none**：旧版只有滚轮缩放和单指平移，且没有
 *    `touch-action`，触屏上一拖就变成整页滚动。
 * 3. **200 条上限说在前面**：服务端 schema 是 nodes/positions 各 200 条，
 *    旧版撞上去只会收到一个 422 的红字。
 * 4. **笔记变了会说话**：签名一变就重建并丢弃覆盖层，界面明说一次。
 *
 * ── 性能：量与算分开 ────────────────────────────────────────────────────
 * 卡片先按上一份尺寸渲染，ResizeObserver 把真实尺寸送回来，`layoutMindmap`
 * （纯函数）算坐标。拖动与平移**不走 React state**：直接写 transform 与受影响的
 * 那几条 <path>，松手才提交一次。300 个节点时这条路是 60fps 与掉帧的分界线。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";

import type { TaskDetail } from "../api/detail";
import { PanelBody } from "../detail/Panels";
import { usePlayback } from "../detail/playback";
import { cx } from "../lib/cx";
import { MindmapCard } from "./MindmapCard";
import {
  edgePath,
  fitViewport,
  initialViewport,
  layoutMindmap,
  zoomAt,
  type LayoutResult,
  type MindmapDensity,
  type Measure,
  type Viewport,
} from "./mindmapLayout";
import { type EditDraft } from "./mindmapState";
import { treeSummaryLabel, visibleNodes, type MindmapTreeNode } from "./mindmapTree";
import { useMindmap } from "./useMindmap";
import styles from "./mindmap.module.css";

/** 整卡拖动的判定阈值。不到这个位移就还是一次普通单击（旧实现同值）。 */
const DRAG_THRESHOLD = 4;
/** 服务端 dx/dy 的取值范围（api/schemas.py）。超出直接 422，所以在本地就夹住。 */
const OFFSET_LIMIT = 50000;
const touchMinimumScale = () => window.matchMedia("(pointer: coarse)").matches ? 1 : undefined;

export interface MindmapPanelProps {
  task: TaskDetail;
  active?: boolean;
  /**
   * 跳时间之前要做的事：单栏下切回左栏、把折叠的播放器露出来。
   * 旧实现叫 `revealVideoForTimestampJump`——从知识图跳时间时不能只让音频
   * 在后台响，要先恢复一个能看见画面的工作区。
   */
  onBeforeSeek?: (() => void) | undefined;
}

export function MindmapPanel({ task, onBeforeSeek, active = true }: MindmapPanelProps) {
  const map = useMindmap(task);
  const { seek } = usePlayback();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!map.savedVersion) return;
    setSaved(true);
    const timer = setTimeout(() => setSaved(false), 1500);
    return () => clearTimeout(timer);
  }, [map.savedVersion]);

  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [density, setDensity] = useState<MindmapDensity>("full");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [measures, setMeasures] = useState<ReadonlyMap<string, Measure>>(() => new Map());

  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const cardsRef = useRef<HTMLDivElement | null>(null);
  const linksRef = useRef<SVGSVGElement | null>(null);
  const zoomLabelRef = useRef<HTMLSpanElement | null>(null);
  const fullscreenButtonRef = useRef<HTMLButtonElement | null>(null);
  const layoutRef = useRef<LayoutResult | null>(null);
  const viewportRef = useRef<Viewport>({ scale: 1, x: 0, y: 0 });
  const editingRef = useRef<string | null>(null);
  editingRef.current = editingId;
  const draggedRef = useRef(false);
  /** 用户自己缩放/平移过：之后面板尺寸变化就不再自动重新适配，别抢他的视角。 */
  const adjustedRef = useRef(false);
  const fittedKeyRef = useRef("");

  const { tree, view, usage, positions, moveNode, autoLayout, commitEdit, restoreNode } = map;

  const visible = useMemo(() => visibleNodes(tree.nodes, collapsed), [tree.nodes, collapsed]);

  const layoutMs = useRef(0);
  const layout = useMemo(() => {
    const started = performance.now();
    const result = layoutMindmap({ nodes: visible, measures, collapsed, positions, density });
    layoutMs.current = Math.round((performance.now() - started) * 100) / 100;
    return result;
  }, [visible, measures, collapsed, positions, density]);

  /** parentId → 它的那些边，拖动时只重画这几条。 */
  const childEdges = useMemo(() => {
    const map_ = new Map<string, string[]>();
    for (const edge of layout.edges) {
      const list = map_.get(edge.parent);
      if (list) list.push(edge.id);
      else map_.set(edge.parent, [edge.id]);
    }
    return map_;
  }, [layout.edges]);

  useLayoutEffect(() => {
    layoutRef.current = layout;
  }, [layout]);

  /* ── 视口：不进 state ────────────────────────────────────────────────
     平移与缩放每秒会产生几十帧，走 state 等于每帧重画整棵树。这里直接写
     stage 的 transform，缩放百分比也直接写进那一个文本节点。 */
  const applyViewport = useCallback(() => {
    const { x, y, scale } = viewportRef.current;
    const stage = stageRef.current;
    if (stage) stage.style.setProperty("--map-scale", String(scale));
    if (stage) stage.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    const label = zoomLabelRef.current;
    if (label) label.textContent = `${Math.round(scale * 100)}%`;
  }, []);

  /**
   * `initial: true` 是「打开面板的第一眼」——它有可读下限，放不下就退到下限并
   * 把根摆到中间（见 mindmapLayout.initialViewport）。「适合画布」按钮走
   * `initial: false`，给的是真正的全图。
   */
  const fit = useCallback((initial = false) => {
    const host = hostRef.current;
    const current = layoutRef.current;
    if (!host || !current?.width) return;
    const box = { width: host.clientWidth, height: host.clientHeight };
    const firstLayer = current.nodes.filter((node) => node.id === "root" || tree.nodes.find((item) => item.id === node.id)?.parent === "root");
    const overview = { width: Math.max(...firstLayer.map((node) => node.x + node.width)) - Math.min(...firstLayer.map((node) => node.x)), height: Math.max(...firstLayer.map((node) => node.y + node.height)) - Math.min(...firstLayer.map((node) => node.y)) };
    viewportRef.current = initial || touchMinimumScale()
      ? initialViewport(overview, box, current.nodes[0], touchMinimumScale())
      : fitViewport(current, box);
    adjustedRef.current = false;
    applyViewport();
  }, [applyViewport, tree.nodes]);

  const zoomBy = useCallback(
    (factor: number) => {
      const host = hostRef.current;
      if (!host) return;
      viewportRef.current = zoomAt(viewportRef.current, factor, {
        x: host.clientWidth / 2,
        y: host.clientHeight / 2,
      }, touchMinimumScale());
      adjustedRef.current = true;
      applyViewport();
    },
    [applyViewport],
  );

  // 手机画布占从面板当前位置到视口底部的剩余高度，不另造62vh的外层滚动。
  useLayoutEffect(() => {
    const root = hostRef.current?.parentElement;
    if (!root || !active || fullscreen) return;
    const measure = () => {
      if (root.closest("[hidden]")) return;
      root.style.setProperty("--map-available", `${Math.max(0, window.innerHeight - root.getBoundingClientRect().top - 18)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    const panel = root.parentElement?.parentElement?.parentElement;
    if (panel) observer.observe(panel);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [active, fullscreen, view.view]);

  /* ── 测量：卡片先渲染，再把真实尺寸送回来 ──────────────────────────── */
  const visibleKey = useMemo(() => visible.map((node) => node.id).join(","), [visible]);
  useLayoutEffect(() => {
    const host = cardsRef.current;
    if (!host) return;
    const elements = Array.from(host.querySelectorAll<HTMLElement>("[data-node-id]"));
    let frame = 0;
    const read = () => {
      frame = 0;
      const next = new Map<string, Measure>();
      for (const element of elements) {
        const id = element.dataset["nodeId"];
        if (!id) continue;
        next.set(id, { width: element.offsetWidth, height: element.offsetHeight });
      }
      setMeasures((previous) => (sameMeasures(previous, next) ? previous : next));
    };
    // ResizeObserver 的回调里同步 setState 会触发「loop completed with undelivered
    // notifications」告警，所以统一挪到下一帧；面板从隐藏变可见（0→N）也走这条路，
    // 不必像旧实现那样再补一个 40ms 的二次测量兜底。
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(read);
    };
    read();
    const observer = new ResizeObserver(schedule);
    for (const element of elements) observer.observe(element);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [visibleKey, density, editingId]);

  /** 首次量准之后自动适配一次；换任务、笔记重建、进出全屏各重来一次。 */
  const fitKey = `${task.id}:${task.mindmap_source_signature}:${fullscreen ? "fs" : "in"}`;
  useEffect(() => {
    if (!layout.width || !visible.length) return;
    if (measures.size < visible.length) return;
    if (fittedKeyRef.current === fitKey) return;
    fittedKeyRef.current = fitKey;
    fit(true);
  }, [layout.width, visible.length, measures, fitKey, fit]);

  /**
   * 面板尺寸变化（拖分栏、旋转屏幕、切到单栏）：用户没自己调过视角时重新适配。
   *
   * **必须先比一比尺寸真的变了没有**。ResizeObserver 在初次观察时就会回调一次，
   * 之后任何一次内容重排也可能带来一个尺寸相同的通知；不比就会出现
   * 「拖完一个节点，整张图自己缩回去了」——那是把用户刚调好的视角抢走。
   */
  const hostSizeRef = useRef({ width: 0, height: 0 });
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    hostSizeRef.current = { width: host.clientWidth, height: host.clientHeight };
    const observer = new ResizeObserver(() => {
      const next = { width: host.clientWidth, height: host.clientHeight };
      const previous = hostSizeRef.current;
      if (next.width === previous.width && next.height === previous.height) return;
      hostSizeRef.current = next;
      if (!adjustedRef.current) fit(true);
      else applyViewport();
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [fit, applyViewport, fullscreen]);

  /* ── 手势：滚轮焦点缩放 / 单指平移 / 双指 pinch ────────────────────── */
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const panRef = useRef<{ x: number; y: number; viewport: Viewport } | null>(null);
  const pinchRef = useRef<{ distance: number; focal: { x: number; y: number }; viewport: Viewport } | null>(
    null,
  );
  const dragRef = useRef<{
    pointerId: number;
    node: MindmapTreeNode;
    element: HTMLElement;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    baseX: number;
    baseY: number;
    active: boolean;
  } | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = host.getBoundingClientRect();
      viewportRef.current = zoomAt(viewportRef.current, Math.exp(-event.deltaY * 0.0012), {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      }, touchMinimumScale());
      adjustedRef.current = true;
      applyViewport();
    };
    host.addEventListener("wheel", onWheel, { passive: false });
    return () => host.removeEventListener("wheel", onWheel);
  }, [applyViewport, fullscreen]);

  const localPoint = useCallback((clientX: number, clientY: number) => {
    const rect = hostRef.current?.getBoundingClientRect();
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
  }, []);

  const repaintEdges = useCallback(
    (nodeId: string) => {
      const current = layoutRef.current;
      const links = linksRef.current;
      if (!current || !links) return;
      const self = current.byId.get(nodeId);
      if (!self) return;
      const paint = (childId: string) => {
        const child = current.byId.get(childId);
        if (!child?.id) return;
        const parentId = current.edges.find((edge) => edge.id === childId)?.parent;
        const parent = parentId ? current.byId.get(parentId) : undefined;
        if (!parent) return;
        links
          .querySelector<SVGPathElement>(`path[data-edge="${cssEscape(childId)}"]`)
          ?.setAttribute("d", edgePath(parent, child));
      };
      paint(nodeId);
      for (const childId of childEdges.get(nodeId) ?? []) paint(childId);
    },
    [childEdges],
  );

  const endGesture = useCallback((pointerId: number) => {
    pointersRef.current.delete(pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (pointersRef.current.size === 0) panRef.current = null;
  }, []);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const pointers = pointersRef.current;
      if (pointers.has(event.pointerId)) {
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      }

      // 双指优先：第二根手指落下时卡片拖动已经被取消（见 onDown）。
      const pinch = pinchRef.current;
      if (pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        if (!a || !b) return;
        const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const focal = localPoint((a.x + b.x) / 2, (a.y + b.y) / 2);
        const zoomed = zoomAt(pinch.viewport, distance / pinch.distance, pinch.focal, touchMinimumScale());
        viewportRef.current = {
          scale: zoomed.scale,
          x: zoomed.x + (focal.x - pinch.focal.x),
          y: zoomed.y + (focal.y - pinch.focal.y),
        };
        adjustedRef.current = true;
        applyViewport();
        return;
      }

      const drag = dragRef.current;
      if (drag && drag.pointerId === event.pointerId) {
        const scale = viewportRef.current.scale || 1;
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (!drag.active) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
          drag.active = true;
          drag.element.dataset["dragging"] = "true";
          window.getSelection?.()?.removeAllRanges();
        }
        const x = drag.originX + dx / scale;
        const y = drag.originY + dy / scale;
        drag.element.style.transform = `translate(${x}px, ${y}px)`;
        const entry = layoutRef.current?.byId.get(drag.node.id);
        if (entry) {
          entry.x = x;
          entry.y = y;
        }
        repaintEdges(drag.node.id);
        return;
      }

      const pan = panRef.current;
      if (!pan) return;
      viewportRef.current = {
        scale: pan.viewport.scale,
        x: pan.viewport.x + (event.clientX - pan.x),
        y: pan.viewport.y + (event.clientY - pan.y),
      };
      adjustedRef.current = true;
      applyViewport();
    };

    const onUp = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (drag && drag.pointerId === event.pointerId) {
        dragRef.current = null;
        delete drag.element.dataset["dragging"];
        if (drag.active) {
          draggedRef.current = true;
          window.setTimeout(() => {
            draggedRef.current = false;
          }, 0);
          const entry = layoutRef.current?.byId.get(drag.node.id);
          const dx = clampOffset((entry?.x ?? drag.originX) - drag.baseX);
          const dy = clampOffset((entry?.y ?? drag.originY) - drag.baseY);
          if (!moveNode(drag.node.id, { dx, dy })) {
            // 撞了 200 条上限：位置没有写进覆盖层，卡片必须弹回去，
            // 否则屏幕上是一个「看起来存下了、刷新就没了」的假状态。
            if (entry) {
              entry.x = drag.originX;
              entry.y = drag.originY;
            }
            drag.element.style.transform = `translate(${drag.originX}px, ${drag.originY}px)`;
            repaintEdges(drag.node.id);
          }
        }
      }
      endGesture(event.pointerId);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [applyViewport, endGesture, localPoint, moveNode, repaintEdges]);

  const onHostPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const pointers = pointersRef.current;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

      if (pointers.size >= 2) {
        // 第二根手指落下 = 这是一次 pinch，不是拖卡片也不是平移。
        const drag = dragRef.current;
        if (drag) {
          delete drag.element.dataset["dragging"];
          drag.element.style.transform = `translate(${drag.originX}px, ${drag.originY}px)`;
          const entry = layoutRef.current?.byId.get(drag.node.id);
          if (entry) {
            entry.x = drag.originX;
            entry.y = drag.originY;
          }
          dragRef.current = null;
        }
        panRef.current = null;
        const [a, b] = [...pointers.values()];
        if (!a || !b) return;
        pinchRef.current = {
          distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
          focal: localPoint((a.x + b.x) / 2, (a.y + b.y) / 2),
          viewport: { ...viewportRef.current },
        };
        return;
      }

      if (event.button !== 0) return;
      const target = event.target as HTMLElement;
      if (target.closest("[data-node-id]") || target.closest("button,input,textarea,a")) return;
      panRef.current = { x: event.clientX, y: event.clientY, viewport: { ...viewportRef.current } };
      setSelectedId(null);
    },
    [localPoint],
  );

  /* ── 卡片交互 ────────────────────────────────────────────────────────── */

  const revealPlayer = useCallback(() => {
    if (fullscreen) setFullscreen(false);
    onBeforeSeek?.();
  }, [fullscreen, onBeforeSeek]);

  const onSelect = useCallback(
    (node: MindmapTreeNode, jump: boolean) => {
      if (draggedRef.current) return;
      setSelectedId(node.id);
      if (!jump) return;
      revealPlayer();
      seek(node.time, node.segmentIndex);
    },
    [revealPlayer, seek],
  );

  const onToggle = useCallback((node: MindmapTreeNode) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      return next;
    });
  }, []);

  const onEdit = useCallback((node: MindmapTreeNode) => {
    setSelectedId(node.id);
    setEditingId(node.id);
  }, []);

  const onCancelEdit = useCallback(() => setEditingId(null), []);

  const onCommit = useCallback(
    (node: MindmapTreeNode, draft: EditDraft) => {
      if (commitEdit(node, draft)) setEditingId(null);
    },
    [commitEdit],
  );

  const onRestore = useCallback(
    (node: MindmapTreeNode) => {
      restoreNode(node);
      setEditingId(null);
    },
    [restoreNode],
  );

  const onDragStart = useCallback((event: ReactPointerEvent<HTMLElement>, node: MindmapTreeNode) => {
    if (event.button !== 0) return;
    if (editingRef.current === node.id) return;
    const target = event.target as HTMLElement;
    if (target.closest("button,input,textarea,a")) return;
    const entry = layoutRef.current?.byId.get(node.id);
    const element = event.currentTarget;
    if (!entry || !(element instanceof HTMLElement)) return;
    dragRef.current = {
      pointerId: event.pointerId,
      node,
      element,
      startX: event.clientX,
      startY: event.clientY,
      originX: entry.x,
      originY: entry.y,
      baseX: entry.baseX,
      baseY: entry.baseY,
      active: false,
    };
  }, []);

  const allCollapsed = collapsed.size > 0;
  const foldAll = useCallback(() => {
    setCollapsed((current) => {
      if (current.size) return new Set<string>();
      return new Set(
        tree.nodes.filter((node) => node.type !== "root" && node.childCount).map((node) => node.id),
      );
    });
    adjustedRef.current = false;
    fittedKeyRef.current = "";
  }, [tree.nodes]);

  /* ── 全屏 ────────────────────────────────────────────────────────────── */
  useEffect(() => {
    if (!fullscreen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setFullscreen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
      // 退出后焦点回到全屏按钮，键盘用户不会掉回 <body>。
      fullscreenButtonRef.current?.focus();
    };
  }, [fullscreen]);

  /* ── 空 / 禁用：整块换成一句说明，不画一张空画布 ────────────────────── */
  if (view.view === "disabled" || view.view === "empty") {
    return (
      <PanelBody>
        <div className={styles.state}>
          <h3 className={styles.stateTitle}>
            {view.view === "disabled" ? "还不能画知识图" : "暂无节点"}
          </h3>
          <div className={styles.rule} aria-hidden="true" />
          <p className={styles.stateText}>{view.hint}</p>
        </div>
      </PanelBody>
    );
  }

  const nodeCount = tree.nodes.length;

  const body = (
    <div className={styles.root} data-fullscreen={fullscreen ? "true" : undefined}>
      <div className={styles.toolbar}>
        <p className={styles.count}>
          <strong className={styles.countNumber}>{nodeCount}</strong> 个节点
          <span className={cx(styles.countDetail, "mono")}>{treeSummaryLabel(tree)}</span>
          {/* 「正在保存」放在这一行、且**不占额外的行**：它是一句来了又走的话，
              放进下面的提示区会让画布高度一变再变，每变一次就重新适配一次视角。 */}
          <span className={styles.saving} role="status">
            {map.saving ? "保存中…" : saved && map.notice?.tone !== "error" ? <span key={map.savedVersion} className={styles.saved}>已保存</span> : ""}
          </span>
        </p>
        <div className={styles.toolbarSpacer} />
        <div className={styles.tools}>
          <button
            type="button"
            className={styles.tool}
            data-press="lift"
            aria-label="缩小"
            onClick={() => zoomBy(1 / 1.25)}
          >
            −
          </button>
          <span ref={zoomLabelRef} className={cx(styles.zoom, "mono")} aria-live="off">
            100%
          </span>
          <button
            type="button"
            className={styles.tool}
            data-press="lift"
            aria-label="放大"
            onClick={() => zoomBy(1.25)}
          >
            ＋
          </button>
          <button
            type="button"
            className={styles.tool}
            data-press="lift"
            onClick={() => fit(false)}
          >
            适合画布
          </button>
          <button type="button" className={styles.tool} data-press="lift" onClick={foldAll}>
            {allCollapsed ? "全部展开" : "全部收起"}
          </button>
          <div className={styles.segmented} role="group" aria-label="节点密度">
            <button
              type="button"
              className={styles.segment}
              data-press="lift"
              aria-pressed={density === "full"}
              onClick={() => setDensity("full")}
            >
              完整
            </button>
            <button
              type="button"
              className={styles.segment}
              data-press="lift"
              aria-pressed={density === "titles"}
              onClick={() => setDensity("titles")}
            >
              只看标题
            </button>
          </div>
          <button
            type="button"
            className={styles.tool}
            data-press="lift"
            onClick={autoLayout}
            disabled={positions.size === 0}
          >
            自动排版
          </button>
          <button
            ref={fullscreenButtonRef}
            type="button"
            className={styles.tool}
            data-press="lift"
            aria-pressed={fullscreen}
            onClick={() => setFullscreen((current) => !current)}
          >
            {fullscreen ? "退出全屏" : "全屏"}
          </button>
        </div>
      </div>

      {view.hint || usage.message || map.notice ? (
        <div className={styles.notices}>
          {view.hint ? <p className={styles.hint}>{view.hint}</p> : null}
          {usage.message ? (
            <p className={cx(styles.hint, usage.full && styles.hintWarn)} role="status">
              {usage.message}
            </p>
          ) : null}
          {map.notice ? (
            <p className={cx(styles.hint, styles.hintNotice)} data-tone={map.notice.tone} role="status">
              {map.notice.text}
              {map.notice.action === "refresh" ? (
                <button type="button" className={styles.inlineLink} onClick={map.refresh}>
                  刷新
                </button>
              ) : null}
              {map.notice.action === "retry" ? (
                <button type="button" className={styles.inlineLink} onClick={map.retry}>
                  重试
                </button>
              ) : null}
              <button type="button" className={styles.inlineLink} onClick={map.dismissNotice}>
                知道了
              </button>
            </p>
          ) : null}
        </div>
      ) : null}

      <div
        ref={hostRef}
        className={styles.canvas}
        onPointerDown={onHostPointerDown}
        role="application"
        aria-label="知识图画布，可拖动平移、滚轮或双指缩放"
      >
        <div
          ref={stageRef}
          className={styles.stage}
          data-density={density}
          data-layout-ms={layoutMs.current}
          style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
        >
          <svg
            ref={linksRef}
            className={styles.links}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            width={layout.width}
            height={layout.height}
            aria-hidden="true"
          >
            {layout.edges.map((edge) => (
              <path key={edge.id} data-edge={edge.id} className={styles.link} d={edge.d} />
            ))}
          </svg>
          <div ref={cardsRef} className={styles.cards}>
            {visible.map((node) => {
              const entry = layout.byId.get(node.id);
              if (!entry) return null;
              return (
                <MindmapCard
                  key={node.id}
                  node={node}
                  layout={entry}
                  density={density}
                  selected={selectedId === node.id}
                  collapsed={collapsed.has(node.id)}
                  editing={editingId === node.id}
                  customized={node.label !== node.originalLabel || node.text !== node.originalText}
                  draftRef={map.draftRef}
                  onSelect={onSelect}
                  onToggle={onToggle}
                  onEdit={onEdit}
                  onCommit={onCommit}
                  onCancelEdit={onCancelEdit}
                  onRestore={onRestore}
                  onDragStart={onDragStart}
                  onBeforeSeek={revealPlayer}
                />
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );

  if (!fullscreen) return body;
  return createPortal(
    <div className={styles.fullscreen} role="dialog" aria-modal="true" aria-label="知识图全屏">
      {body}
    </div>,
    document.body,
  );
}

function sameMeasures(a: ReadonlyMap<string, Measure>, b: ReadonlyMap<string, Measure>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, value] of b) {
    const previous = a.get(id);
    if (!previous || previous.width !== value.width || previous.height !== value.height) return false;
  }
  return true;
}

function clampOffset(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-OFFSET_LIMIT, Math.min(OFFSET_LIMIT, Math.round(value * 100) / 100));
}

/** node id 是 `[A-Za-z0-9_-]{1,64}`，但选择器里仍然按标准转义，别留一个注入面。 */
function cssEscape(value: string): string {
  const escape = (globalThis as { CSS?: { escape?: (value: string) => string } }).CSS?.escape;
  return escape ? escape(value) : value.replace(/[^\w-]/g, "");
}
