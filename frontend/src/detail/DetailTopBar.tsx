import { asrEngineName } from "../notifications/presentation";
/**
 * 详情页顶栏 —— 全页**唯一**的全局控制区。
 *
 * 审计里详情页最重的结构病是「控制区五处并列」：顶栏、转录指挥条、右栏顶部、
 * 笔记工具行、页脚，各摆一排按钮。用户找一个功能要扫五个位置，
 * 而「专注模式」这种会改变整个版面的开关偏偏被放在页脚最不显眼的角落。
 *
 * 收敛后的规则：
 *   · **作用于整个任务或整个版面**的东西，全部在这里（返回、改名、状态、
 *     分享、导出、存入 Obsidian、专注模式、移动端分栏、外观、账号）。
 *   · **只作用于某一块内容**的东西，贴在那块内容自己的标题行上
 *     （转录面板头、AI 面板头），不再上浮成第三、第四条全局工具条。
 *   · 页脚整个删除。
 *
 * 专注模式因此从页脚提到顶栏，并且是一个**常驻可见的按钮**而不是菜单深处的
 * 一项——它改变的是用户眼前的整块版面，藏起来等于让人猜。
 */
import { ChangePasswordDialog } from "../dialogs/ChangePasswordDialog";
import { McpDialog } from "../dialogs/McpDialog";
import { useEffect, useRef, useState } from "react";
import { useBackToWorkbench } from "../app/navigation";

import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "../components/DropdownMenu";
import { useToast } from "../components/Toast";
import { StatusBadge } from "../components/StatusBadge";
import { Skeleton } from "../components/Skeleton";
import { AiSettingsDialog } from "../dialogs/AiSettingsDialog";
import { BrandMark } from "../brand/BrandMark";
import { useTheme, type ThemePreference } from "../design/theme";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { useEnterSubmit } from "../hooks/useEnterSubmit";
import { focusWhenExposed } from "../lib/focus";
import { cx } from "../lib/cx";
import {
  downloadExport,
  EXPORT_FORMATS,
  renameTask,
  saveToObsidian,
  type ExportFormat,
  type TaskDetail,
} from "../api/detail";
import type { CurrentUser } from "../api/session";
import { logout } from "../api/session";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  DownloadIcon,
  FocusExitIcon,
  FocusIcon,
  LogoutIcon,
  RenameIcon,
  ShareIcon,
  VaultIcon,
} from "../design/icons";
import { canUseContent, formatLength, sourceLabel, statusExplanation } from "./format";
import styles from "./detail.module.css";

/** 服务端 TaskTitleUpdateInput 允许 500，老页面自己收到 180，沿用之。 */
const TITLE_MAX = 180;

/** 与 Workspace.tsx / detail.module.css 的断点严格一致；改一处必须改三处。 */
const SINGLE_COLUMN_MAX_WIDTH = 820;
/** 往下滚过这么多像素，顶栏收成一排。 */
const COMPACT_AFTER_PX = 24;

const THEME_LABEL: Record<ThemePreference, string> = {
  system: "跟随系统",
  light: "浅色",
  dark: "深色",
};

export interface DetailTopBarProps {
  aiSettingsOpen: boolean;
  onAISettingsChange: (open: boolean) => void;
  task: TaskDetail | undefined;
  loading: boolean;
  user: CurrentUser | undefined;
  obsidianReady: boolean;
  focusMode: boolean;
  onToggleFocus: () => void;
  /** ≤820px 的单栏切换。桌面端不渲染。 */
  mobilePane: "transcript" | "aside";
  onMobilePane: (pane: "transcript" | "aside") => void;
  onRenamed: (result: { title: string; title_revision: number; updated_at: string }) => void;
}

export function DetailTopBar({
  aiSettingsOpen,
  onAISettingsChange,
  task,
  loading,
  user,
  obsidianReady,
  focusMode,
  onToggleFocus,
  mobilePane,
  onMobilePane,
  onRenamed,
}: DetailTopBarProps) {
  const backToWorkbench = useBackToWorkbench();
  const { preference, setPreference } = useTheme();
  const [renaming, setRenaming] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const accountRef = useRef<HTMLButtonElement | null>(null);
  const renameTriggerRef = useRef<HTMLButtonElement | null>(null);
  const exportable = canUseContent(task);

  useEffect(() => {
    if (task?.title) document.title = `${task.title} · Video Transcriber`;
  }, [task?.title]);

  /* ── 滚动时顶栏收成一排（≤820px）────────────────────────────────────
   *
   * 375×812 实测：顶栏 188px（23% 视口）+ 画面 + 面板头，正文只剩 21%。
   * 顶栏是粘性的，所以这 188px 是**一直**占着的——读一整篇长转录的全过程里，
   * 屏幕最上面近四分之一始终写着任务名、状态、来源和两颗切栏按钮，
   * 而那些信息读者只需要看一眼。
   *
   * 往下滚就把「元信息 + 切栏」收起来（只留返回、标题、操作），往上滚立刻还原。
   * 不做成「一滚就全隐藏」：切栏那两颗按钮是单栏下去 AI 工作区的主入口，
   * 整条藏掉会让人找不到（左右滑手势是补充，不是替代）。
   *
   * ⚠ 监听走 document 的**捕获**阶段：单栏下真正在滚的是 `.workspace`，
   *   scroll 事件不冒泡，只有捕获阶段拿得到。
   */
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    let last = 0;
    const onScroll = (event: Event) => {
      if (window.innerWidth > SINGLE_COLUMN_MAX_WIDTH) {
        setCompact(false);
        return;
      }
      const node = event.target as HTMLElement | null;
      const top = node && "scrollTop" in node ? node.scrollTop : 0;
      if (top <= COMPACT_AFTER_PX) setCompact(false);
      else if (top > last + 4) setCompact(true);
      else if (top < last - 8) setCompact(false);
      last = top;
    };
    document.addEventListener("scroll", onScroll, true);
    return () => document.removeEventListener("scroll", onScroll, true);
  }, []);

  /**
   * 导出。四种格式共用一个动作，于是「连点两下」「先点 txt 再点 srt」都只会
   * 执行第一次——useAsyncAction 的闸是 ref 同步判定的，同一帧内也拦得住。
   *
   * 真正的修复在 downloadExport 里：它走 api/client.ts 的 download()，
   * 先把响应取回来验状态码再落盘。老代码建一个 `<a download>` 点一下就无条件
   * 弹绿色「正在导出」，服务端 401/409/500 时用户看到的仍然是成功（审计 I1）。
   */
  const exportAction = useAsyncAction(
    async (format: ExportFormat) => {
      if (!task) throw new Error("任务尚未加载");
      await downloadExport(task.id, format);
      return format;
    },
    {
      successMessage: (format) => `已导出 ${String(format).toUpperCase()}`,
      errorMessage: (error) => (error instanceof Error ? error.message : "导出失败"),
    },
  );

  /**
   * 存入 Obsidian。服务端遇到重名会写 `note 2.md`、`note 3.md`，
   * 所以连点会真的产生多份文件（审计 A9：老代码这里没有任何保护，
   * 而且开关在菜单里，菜单一关按钮就没了，disabled 形同虚设）。
   */
  const obsidianAction = useAsyncAction(
    async () => {
      if (!task) throw new Error("任务尚未加载");
      return saveToObsidian(task.id);
    },
    {
      successMessage: (result) => `已存入 Obsidian：${result.note_path}`,
      errorMessage: (error) => (error instanceof Error ? error.message : "存入失败"),
    },
  );

  const copyLink = useAsyncAction(
    async () => {
      await navigator.clipboard.writeText(window.location.href);
    },
    { successMessage: "页面链接已复制", errorMessage: "浏览器拒绝了剪贴板访问，请手动复制地址栏" },
  );

  const nativeShare = useAsyncAction(
    async () => {
      await navigator.share({ title: document.title, url: window.location.href });
    },
    { silent: true },
  );

  const signOut = useAsyncAction(
    async () => {
      await logout();
      window.location.assign("/login");
    },
    { silent: true },
  );

  const canNativeShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const initial = (user?.email ?? "?").slice(0, 1).toUpperCase();

  return (
    <header className={styles.topbar} data-compact={compact ? "true" : undefined}>
      <div className={styles.topbarMain}>
        <a className={styles.back} href="/" onClick={backToWorkbench} data-press="lift" aria-label="返回工作台">
          <ArrowLeftIcon size={17} />
        </a>
        <span className={styles.brandMark} aria-hidden="true">
          <BrandMark size={20} />
        </span>

        <div className={styles.titleZone}>
          {loading && !task ? (
            <>
              <Skeleton width="min(38vw, 320px)" height="18px" />
              <Skeleton width="180px" height="12px" />
            </>
          ) : renaming && task ? (
            <RenameForm
              task={task}
              onCancel={() => {
                setRenaming(false);
                renameTriggerRef.current?.focus();
              }}
              onDone={(result) => {
                setRenaming(false);
                onRenamed(result);
                renameTriggerRef.current?.focus();
              }}
            />
          ) : (
            <>
              <div className={styles.titleRow}>
                <h1 className={styles.title} title={task?.title ?? ""}>
                  {task?.title ?? "任务详情"}
                </h1>
                <button
                  ref={renameTriggerRef}
                  type="button"
                  className={styles.iconButton}
                  disabled={!task}
                  aria-label="重命名任务"
                  onClick={() => setRenaming(true)}
                >
                  <RenameIcon size={15} />
                </button>
              </div>
              <p className={cx(styles.meta, "mono")}>
                {task ? (
                  <>
                    <StatusBadge status={task.status} />
                    <span className={styles.metaDot} aria-hidden="true">
                      ·
                    </span>
                    <span>{sourceLabel(task.source_type)}</span>
                    {formatLength(task.duration) ? (
                      <>
                        <span className={styles.metaDot} aria-hidden="true">
                          ·
                        </span>
                        <span>{formatLength(task.duration)}</span>
                      </>
                    ) : null}
                    {/* 句数从转录面板头搬到这里。它是「这条任务有多长」的事实，
                        与「已完成 · 本地文件 · 8 分钟」是同一类，本就该排在一起；
                        留在面板头里它只会跟那一排控件抢宽度。 */}
                    {task.segments?.length ? (
                      <>
                        <span className={styles.metaDot} aria-hidden="true">
                          ·
                        </span>
                        <span>{task.segments.length} 句</span>
                      </>
                    ) : null}
                    {/* 成功的任务不再补一句「转录完成」：左边那枚状态徽标已经把
                        同一件事说过了，再写一遍只是把副标题撑长。
                        排队 / 处理中 / 失败三种状态里，这句话带着徽标没有的信息
                        （还要等多久、失败原因），必须留着。 */}
                    {task.status !== "success" ? (
                      <>
                        <span
                          className={cx(styles.metaDot, styles.metaDotTrailing)}
                          aria-hidden="true"
                        >
                          ·
                        </span>
                        <span className={styles.metaNote}>{statusExplanation(task)}</span>
                      </>
                    ) : null}
                  </>
                ) : (
                  <span className={styles.metaNote}>正在加载任务…</span>
                )}
              </p>
              {asrEngineName(task?.asr_engine, task?.source_type, task?.subtitle_origin, task?.asr_model) ? (
                <p className={styles.asrModel}>转录：{asrEngineName(task?.asr_engine, task?.source_type, task?.subtitle_origin, task?.asr_model)}</p>
              ) : null}
            </>
          )}
        </div>

        <div className={styles.topbarActions}>
          {/* 专注模式：常驻按钮，不进菜单。它改变的是整块版面。 */}
          <button
            type="button"
            className={styles.actionButton}
            data-press="lift"
            aria-pressed={focusMode}
            onClick={onToggleFocus}
          >
            {focusMode ? <FocusExitIcon size={16} /> : <FocusIcon size={16} />}
            <span className={styles.actionLabel}>{focusMode ? "退出专注" : "专注"}</span>
          </button>

          <DropdownMenu
            align="end"
            trigger={
              <button type="button" className={styles.actionButton} data-press="lift">
                <ShareIcon size={16} />
                <span className={styles.actionLabel}>分享</span>
              </button>
            }
          >
            <DropdownMenuLabel>分享这一页</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => void copyLink.run()}>复制页面链接</DropdownMenuItem>
            {canNativeShare ? (
              <DropdownMenuItem onSelect={() => void nativeShare.run()}>
                用系统分享…
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuLabel>只有你自己能打开这个链接，登录后才可见</DropdownMenuLabel>
          </DropdownMenu>

          <DropdownMenu
            align="end"
            trigger={
              <button
                type="button"
                className={cx(styles.actionButton, styles.primaryAction)}
                data-press="lift"
                aria-busy={exportAction.pending || obsidianAction.pending || undefined}
              >
                <DownloadIcon size={16} />
                <span className={styles.actionLabel}>
                  {exportAction.pending ? "导出中…" : "导出"}
                </span>
              </button>
            }
          >
            <DropdownMenuLabel>导出转录</DropdownMenuLabel>
            {EXPORT_FORMATS.map((item) => (
              <DropdownMenuItem
                key={item.format}
                disabled={!exportable || exportAction.pending}
                onSelect={() => void exportAction.run(item.format)}
              >
                <DownloadIcon size={16} />
                {item.label}
              </DropdownMenuItem>
            ))}
            {/* 禁用项不可聚焦，光置灰等于让用户猜为什么点不动。 */}
            {!exportable ? (
              <DropdownMenuLabel>{statusExplanation(task)}，暂时不能导出</DropdownMenuLabel>
            ) : null}
            {/* 老逻辑沿用：只有 /api/health 报 obsidian_configured 才出现这一项。 */}
            {obsidianReady ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={!exportable || obsidianAction.pending}
                  onSelect={() => void obsidianAction.run()}
                >
                  <VaultIcon size={16} />
                  {obsidianAction.pending ? "正在存入…" : "存入 Obsidian"}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenu>

          <DropdownMenu
            align="end"
            trigger={
              <button ref={accountRef} type="button" className={styles.avatarButton} aria-label="账号与外观">
                <span className={styles.avatar} aria-hidden="true">
                  {initial}
                </span>
                <ChevronDownIcon size={14} className={styles.chevron} />
              </button>
            }
          >
            <DropdownMenuLabel>{user?.email ?? "已登录"}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => setPasswordOpen(true)}>修改密码</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onAISettingsChange(true)}>模型设置</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setMcpOpen(true)}>连接 AI 工具</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>外观 · {THEME_LABEL[preference]}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={preference}
              onValueChange={(next) => setPreference(next as ThemePreference)}
            >
              <DropdownMenuRadioItem value="system">跟随系统</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="light">浅色</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="dark">深色</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem danger disabled={signOut.pending} onSelect={() => void signOut.run()}>
              <LogoutIcon size={16} />
              {signOut.pending ? "正在退出…" : "退出登录"}
            </DropdownMenuItem>
          </DropdownMenu>
        </div>
      </div>

      {/* ≤820px 才出现的单栏切换。放在顶栏之内，而不是另起一条控制条。 */}
      <div className={styles.paneSwitch} role="group" aria-label="切换工作区">
        <button
          type="button"
          className={styles.paneSwitchButton}
          data-press="lift"
          aria-pressed={mobilePane === "transcript"}
          onClick={() => onMobilePane("transcript")}
        >
          视频与转录
        </button>
        <button
          type="button"
          className={styles.paneSwitchButton}
          data-press="lift"
          aria-pressed={mobilePane === "aside"}
          onClick={() => onMobilePane("aside")}
        >
          AI 工作区
        </button>
      </div>

      {/* 导出与存入的进行中状态要被读屏念出来，光靠按钮上的字不够。 */}
      <span className={styles.srOnly} aria-live="polite">
        {exportAction.pending ? "正在导出，请稍候" : ""}
        {obsidianAction.pending ? "正在存入 Obsidian，请稍候" : ""}
      </span>
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} returnFocusRef={accountRef} />
      <McpDialog open={mcpOpen} onOpenChange={setMcpOpen} />
      <AiSettingsDialog open={aiSettingsOpen} user={user} onOpenChange={(open) => {
        onAISettingsChange(open);
        if (!open) requestAnimationFrame(() => accountRef.current?.focus());
      }} />
    </header>
  );
}

function RenameForm({
  task,
  onCancel,
  onDone,
}: {
  task: TaskDetail;
  onCancel: () => void;
  onDone: (result: { title: string; title_revision: number; updated_at: string }) => void;
}) {
  const toast = useToast();
  const [value, setValue] = useState(task.title);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(
    () => focusWhenExposed(() => inputRef.current, (node) => (node as HTMLInputElement).select()),
    [],
  );

  const action = useAsyncAction(
    async () => {
      const title = value.replace(/\s+/g, " ").trim();
      if (!title) throw new Error("名称不能为空");
      if (title.length > TITLE_MAX) throw new Error(`名称不能超过 ${TITLE_MAX} 个字符`);
      // 乐观锁：带上本地已知的 title_revision，服务端发现别处改过就 409 而不是静默覆盖。
      return renameTask(task.id, title, task.title_revision);
    },
    {
      // silent 关掉的是**自动**反馈，成功与失败在这里各走各的路：
      //   成功 → toast（标题变了但输入框收起来了，需要一句确认）
      //   失败 → 只走内联（错误就在输入框旁边；再补一条 toast 就是同一句话说两遍，
      //          正是审计 C 类记录的「7 处 showPageError + toast 双发」）
      silent: true,
      onSuccess: (result) => {
        toast.success("名称已更新");
        onDone(result);
      },
      onError: (caught) => {
        setError(caught instanceof Error ? caught.message : "改名失败");
        inputRef.current?.focus();
        inputRef.current?.select();
      },
    },
  );

  const submitHandlers = useEnterSubmit(() => void action.run());

  return (
    <div className={styles.renameZone}>
      <div className={styles.renameForm}>
        <input
          ref={inputRef}
          className={styles.renameInput}
          value={value}
          disabled={action.pending}
          aria-label="任务名称"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "detail-rename-error" : undefined}
          maxLength={TITLE_MAX}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
              return;
            }
            submitHandlers.onKeyDown(event);
          }}
          onCompositionStart={submitHandlers.onCompositionStart}
          onCompositionEnd={submitHandlers.onCompositionEnd}
        />
        <button
          type="button"
          className={styles.ghostButton}
          data-press="lift"
          disabled={action.pending}
          onClick={() => void action.run()}
        >
          {action.pending ? "保存中" : "保存"}
        </button>
        <button
          type="button"
          className={styles.ghostButton}
          data-press="lift"
          disabled={action.pending}
          onClick={onCancel}
        >
          取消
        </button>
      </div>
      {error ? (
        <p className={styles.renameError} id="detail-rename-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
