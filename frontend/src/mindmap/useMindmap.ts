/**
 * 思维导图的数据层：构树、覆盖层、串行保存、笔记变更后的重建。
 *
 * 界面（MindmapPanel）只管画和量，所有「什么时候重建、什么时候发请求、
 * 请求失败之后本地那份还算不算数」的判断都在这里，纯逻辑在 mindmapState.ts。
 *
 * ── 三条硬约定 ──────────────────────────────────────────────────────────
 * 1. **同一时刻只有一条 PATCH 在飞**。见 mindmapState.ts 的队列注释；
 *    这里只负责把 `send` 真的发出去，以及把响应里的 4 个派生字段写回缓存。
 * 2. **写回四个派生字段**（content_revision / mindmap_revision /
 *    mindmap_source_signature / summary_mode）。漏一个，下一次保存必然 409。
 * 3. **签名一变就重建**。服务端在笔记变化时会把 mindmap 清空并 bump revision，
 *    此时本地那份覆盖层指向的是旧树，套上去会把用户改过的标题贴到无关节点上。
 *    正确做法是整体丢弃并说一句话，而不是尽力保住几条。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "../api/client";
import { updateMindmap, type TaskDetail } from "../api/detail";
import { invalidateTask, patchTask, taskKey } from "../detail/useDetailTask";
import {
  applyOverlay,
  buildMindmapTree,
  type MindmapTree,
  type MindmapTreeNode,
  type OverlayNode,
  type OverlayPosition,
} from "./mindmapTree";
import {
  canAddOverlay,
  deriveMindmapView,
  editChanged,
  IDLE_QUEUE,
  overlaySnapshot,
  overlayUsage,
  prepareEdit,
  queueSave,
  queueSettle,
  snapshotCounts,
  STALE_HINT,
  type EditDraft,
  type MindmapSnapshot,
  type MindmapViewState,
  type OverlayUsage,
  type SaveOutcome,
  type SaveQueue,
} from "./mindmapState";

export type NoticeTone = "info" | "warn" | "error";

export interface MindmapNotice {
  tone: NoticeTone;
  text: string;
  /** 「刷新」这类可动手的出路；null = 只是一句话。 */
  action: "refresh" | "retry" | null;
}

/** 编辑器每次输入都把当前值写进这里（用 ref，避免每敲一个字重画整棵树）。 */
export interface EditDraftRef {
  current: { id: string; label: string; text: string } | null;
}

export interface UseMindmapResult {
  /** 已套上覆盖层的树。 */
  tree: MindmapTree;
  view: MindmapViewState;
  usage: OverlayUsage;
  positions: ReadonlyMap<string, OverlayPosition>;
  saving: boolean;
  savedVersion: number;
  notice: MindmapNotice | null;
  dismissNotice: () => void;
  refresh: () => void;
  retry: () => void;
  /** 拖完一个节点：写偏移并入队保存。返回 false = 撞了 200 上限，没有写。 */
  moveNode: (id: string, offset: OverlayPosition) => boolean;
  /** 「自动排版」：清空全部偏移并保存。 */
  autoLayout: () => void;
  /** 提交一次就地编辑。返回 false = 没提交（标题空了 / 撞上限）。 */
  commitEdit: (node: MindmapTreeNode, draft: EditDraft) => boolean;
  /** 「恢复原文」：删掉这个节点的改写。 */
  restoreNode: (node: MindmapTreeNode) => void;
  /** 编辑器把当前输入写进它；重建时用来抢救刚打的字。 */
  draftRef: EditDraftRef;
}

export function useMindmap(task: TaskDetail | undefined): UseMindmapResult {
  const client = useQueryClient();
  const taskId = task?.id ?? "";

  /* ── 构树 ────────────────────────────────────────────────────────────
     依赖刻意逐字段列出而不是整个 task：轮询每 3 秒回来一次，只要 summary_md
     没变就不该重算 40–300 个节点的正则解析。 */
  const title = task?.title ?? "";
  const summaryMd = task?.summary_md ?? "";
  const summaryMode = task?.summary_mode ?? "";
  const segments = task?.segments;
  const chapters = task?.chapters;
  const signature = task?.mindmap_source_signature ?? "";

  const baseTree = useMemo(
    () => buildMindmapTree({ title, summary_md: summaryMd, summary_mode: summaryMode, segments, chapters }),
    [title, summaryMd, summaryMode, segments, chapters],
  );

  const serverOverlay = useMemo(
    () => applyOverlay(baseTree.nodes, task?.mindmap, signature),
    [baseTree, task?.mindmap, signature],
  );

  /** 本地覆盖层。首屏取服务端那份，之后只在签名变化时整体换掉。 */
  const [local, setLocal] = useState(() => ({
    signature,
    overrides: serverOverlay.overrides,
    positions: serverOverlay.positions,
  }));
  const [notice, setNotice] = useState<MindmapNotice | null>(null);
  const [savedVersion, setSavedVersion] = useState(0);
  const [queue, setQueue] = useState<SaveQueue>(IDLE_QUEUE);

  const draftRef = useRef<{ id: string; label: string; text: string } | null>(null);
  const queueRef = useRef<SaveQueue>(IDLE_QUEUE);
  queueRef.current = queue;
  const taskRef = useRef<TaskDetail | undefined>(task);
  taskRef.current = task;
  const localRef = useRef(local);
  localRef.current = local;

  /* ── 笔记一变就重建 ──────────────────────────────────────────────────
     `mmFlushEdit` 的意思在这里保留：重建撞上正在编辑时，先把已经敲进去的字
     落成覆盖层，节点在新树里还在就不丢。旧代码这一步是为了对抗自己的整页重绘，
     新版 React 不会因为轮询就卸载编辑器，但**签名变了**这一次确实要换掉整棵树。 */
  useEffect(() => {
    if (localRef.current.signature === signature) return;
    const draft = draftRef.current;
    const overrides = new Map(serverOverlay.overrides);
    if (draft?.label) {
      const prepared = prepareEdit({ label: draft.label, text: draft.text });
      if (!prepared.empty) overrides.set(draft.id, prepared.value);
    }
    draftRef.current = null;
    setLocal({ signature, overrides, positions: serverOverlay.positions });
    setQueue(IDLE_QUEUE);
    setNotice({ tone: "info", text: STALE_HINT, action: null });
  }, [signature, serverOverlay]);

  /** 套上本地覆盖层的树。 */
  const tree = useMemo<MindmapTree>(() => {
    if (!local.overrides.size) return baseTree;
    return {
      source: baseTree.source,
      nodes: baseTree.nodes.map((node) => {
        const override = local.overrides.get(node.id);
        if (!override) return node;
        return { ...node, label: override.label || node.label, text: override.text };
      }),
    };
  }, [baseTree, local.overrides]);

  const view = useMemo(
    () => deriveMindmapView(task, tree, serverOverlay.discarded),
    [task, tree, serverOverlay.discarded],
  );

  const usage = useMemo(
    () => overlayUsage({ nodes: local.overrides.size, positions: local.positions.size }),
    [local.overrides.size, local.positions.size],
  );

  /* ── 串行保存 ────────────────────────────────────────────────────────── */

  const settle = useRef<(outcome: SaveOutcome) => void>(() => {});
  const send = useRef<(snapshot: MindmapSnapshot) => void>(() => {});

  send.current = (snapshot: MindmapSnapshot) => {
    const current = taskRef.current;
    if (!current) return;
    void updateMindmap(taskId, {
      nodes: snapshot.nodes,
      positions: snapshot.positions,
      sourceSignature: current.mindmap_source_signature,
      expectedMindmapRevision: current.mindmap_revision,
    })
      .then((result) => {
        // 四个派生字段一个都不能漏，否则下一次保存必然 409。
        patchTask(client, taskId, {
          mindmap: result.mindmap,
          updated_at: result.updated_at,
          content_revision: result.content_revision,
          mindmap_revision: result.mindmap_revision,
          mindmap_source_signature: result.mindmap_source_signature,
          summary_mode: result.summary_mode,
        });
        settle.current("ok");
      })
      .catch((error: unknown) => {
        const status = error instanceof ApiError ? error.status : 0;
        const message = error instanceof Error ? error.message : "请稍后重试";
        if (status === 409) {
          // 服务端分得清是「笔记变了」还是「导图在别处被改过」，原样转达。
          setNotice({ tone: "error", text: `${message}（本地未保存的修改已丢弃）`, action: "refresh" });
          invalidateTask(client, taskId);
          settle.current("conflict");
          return;
        }
        setNotice({
          tone: "error",
          text: status === 422 ? message : `没有保存成功：${message}`,
          action: "retry",
        });
        settle.current("error");
      });
  };

  settle.current = (outcome: SaveOutcome) => {
    const step = queueSettle(queueRef.current, outcome);
    queueRef.current = step.queue;
    setQueue(step.queue);
    if (step.send) send.current(step.send);
    else if (outcome === "ok") setSavedVersion((n) => n + 1);
  };

  const enqueue = useCallback(
    (overrides: Map<string, OverlayNode>, positions: Map<string, OverlayPosition>) => {
      const snapshot = overlaySnapshot(overrides, positions, baseTree.nodes);
      const step = queueSave(queueRef.current, snapshot);
      queueRef.current = step.queue;
      setQueue(step.queue);
      if (step.send) send.current(step.send);
    },
    [baseTree.nodes],
  );

  /* ── 写操作 ──────────────────────────────────────────────────────────── */

  const moveNode = useCallback(
    (id: string, offset: OverlayPosition): boolean => {
      const current = localRef.current;
      const counts = { nodes: current.overrides.size, positions: current.positions.size };
      if (!canAddOverlay(counts, "positions", current.positions.has(id))) return false;
      const positions = new Map(current.positions);
      positions.set(id, offset);
      const next = { ...current, positions };
      localRef.current = next;
      setLocal(next);
      enqueue(next.overrides, positions);
      return true;
    },
    [enqueue],
  );

  const autoLayout = useCallback(() => {
    const current = localRef.current;
    if (!current.positions.size) return;
    const next = { ...current, positions: new Map<string, OverlayPosition>() };
    localRef.current = next;
    setLocal(next);
    enqueue(next.overrides, next.positions);
  }, [enqueue]);

  const commitEdit = useCallback(
    (node: MindmapTreeNode, draft: EditDraft): boolean => {
      const prepared = prepareEdit(draft);
      if (prepared.empty) {
        setNotice({ tone: "warn", text: "节点标题不能为空", action: null });
        return false;
      }
      if (!editChanged(node, prepared.value)) {
        draftRef.current = null;
        return true;
      }
      const current = localRef.current;
      const counts = { nodes: current.overrides.size, positions: current.positions.size };
      if (!canAddOverlay(counts, "nodes", current.overrides.has(node.id))) {
        setNotice({
          tone: "warn",
          text: `自定义节点已达上限 ${counts.nodes}/200，这条修改没有保存；先「恢复原文」几个节点再改`,
          action: null,
        });
        return false;
      }
      draftRef.current = null;
      const overrides = new Map(current.overrides);
      overrides.set(node.id, prepared.value);
      const next = { ...current, overrides };
      localRef.current = next;
      setLocal(next);
      if (prepared.truncated) {
        setNotice({ tone: "warn", text: "内容超出上限，已截断到标题 80 字 / 正文 4000 字", action: null });
      }
      enqueue(overrides, next.positions);
      return true;
    },
    [enqueue],
  );

  const restoreNode = useCallback(
    (node: MindmapTreeNode) => {
      const current = localRef.current;
      if (!current.overrides.has(node.id)) return;
      const overrides = new Map(current.overrides);
      overrides.delete(node.id);
      const next = { ...current, overrides };
      localRef.current = next;
      setLocal(next);
      enqueue(overrides, next.positions);
    },
    [enqueue],
  );

  const refresh = useCallback(() => {
    setNotice(null);
    if (taskId) void client.refetchQueries({ queryKey: taskKey(taskId) });
  }, [client, taskId]);

  const retry = useCallback(() => {
    setNotice(null);
    const current = localRef.current;
    enqueue(current.overrides, current.positions);
  }, [enqueue]);

  const dismissNotice = useCallback(() => setNotice(null), []);

  return {
    tree,
    view,
    usage,
    positions: local.positions,
    saving: Boolean(queue.inFlight || queue.pending),
    savedVersion,
    notice,
    dismissNotice,
    refresh,
    retry,
    moveNode,
    autoLayout,
    commitEdit,
    restoreNode,
    draftRef,
  };
}

/** 快照条数（面板头报数用；也让契约测试能确认前端真的在数）。 */
export { snapshotCounts };
