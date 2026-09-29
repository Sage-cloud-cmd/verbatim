import { AdminNotifications } from "../notifications/AdminNotifications";
/**
 * 顶栏：品牌 + 全局搜索（⌘K）+ 用户头像菜单。
 *
 * 老工作台有三套外壳（顶栏 / 侧栏 / 移动顶栏）并存，同一个功能最多 5 个入口，
 * 而侧栏在桌面端从来不显示。这里只有一套，每个功能一个入口。
 *
 * 菜单里那五个低频功能（录音 / 粘贴字幕 / 模型设置 / 数据与空间 / 浏览器扩展）
 * 现在各自是一个新版弹窗，由页面层持有开关状态（见 WorkbenchPage）。
 * 顶栏只负责「点了哪一项」，不知道弹窗长什么样，也不再往旧版页面跳。
 */
import { ChangePasswordDialog } from "../dialogs/ChangePasswordDialog";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Link, useNavigate } from "react-router";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "../components/DropdownMenu";
import { useToast } from "../components/Toast";
import { useTheme, type ThemePreference } from "../design/theme";
import { cx } from "../lib/cx";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { BrandMark } from "../brand/BrandMark";
import type { CurrentUser } from "../api/session";
import { logout } from "../api/session";
import type { CompletionNotice } from "./useCompletionNotice";
import {
  BellIcon,
  BellOffIcon,
  ChevronDownIcon,
  DatabaseIcon,
  LinkIcon,
  LogoutIcon,
  PuzzleIcon,
  CaptionIcon,
  MicIcon,
  SearchIcon,
  ShieldIcon,
  SparkIcon,
} from "../design/icons";
import styles from "./workbench.module.css";

const THEME_LABEL: Record<ThemePreference, string> = {
  system: "跟随系统",
  light: "浅色",
  dark: "深色",
};

/** 菜单里那五个弹窗的标识。开关由页面层持有。 */
export type WorkbenchDialog = "record" | "paste" | "ai" | "storage" | "extension" | "mcp";

export interface TopBarProps {
  user: CurrentUser | undefined;
  /** 「完成时通知我」的开关。入口放在头像菜单里：它是一个跟着账号走的偏好，
      不是新建任务这一屏的操作，放进新建区会和「开始转录」抢主视觉。 */
  notice: CompletionNotice;
  onOpenSearch: () => void;
  /** 打开某个设置弹窗。 */
  onOpenDialog: (dialog: WorkbenchDialog) => void;
  /** 搜索弹层关闭后要把焦点还回来的那个按钮。⌘K 唤起时 Radix 没有触发元素可还原。 */
  searchTriggerRef?: RefObject<HTMLButtonElement | null> | undefined;
  /** 头像菜单里那五个弹窗关闭后要把焦点还回来的那颗头像触发按钮。
      弹窗由 menuitem 打开，但菜单关闭时 menuitem 已经卸载，Radix 在那个
      节点上无处还原焦点——统一还给菜单本身的触发器。 */
  avatarTriggerRef?: RefObject<HTMLButtonElement | null> | undefined;
}

export function TopBar({
  user,
  notice,
  onOpenSearch,
  onOpenDialog,
  searchTriggerRef,
  avatarTriggerRef: providedAvatarTriggerRef,
}: TopBarProps) {
  const navigate = useNavigate();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const fallbackAvatarRef = useRef<HTMLButtonElement>(null);
  const avatarTriggerRef = providedAvatarTriggerRef ?? fallbackAvatarRef;
  const toast = useToast();
  const { preference, setPreference } = useTheme();

  // ⌘K / Ctrl+K 唤起搜索。挂在 document 上，输入框里也能用。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onOpenSearch();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onOpenSearch]);

  const signOut = useAsyncAction(
    async () => {
      await logout();
      window.location.assign("/login");
    },
    { silent: true },
  );

  const onToggleNotice = () => {
    void notice.toggle().then((next) => {
      if (next === "on") {
        toast.success("已开启完成通知", "任务跑完时，如果你不在这个页面上，会收到一条系统通知");
      } else if (next === "off") {
        toast.info("已关闭完成通知");
      } else if (next === "denied") {
        // 被拒绝之后再调 requestPermission 不会有任何界面，必须把恢复路径说出来，
        // 而不是留一个点了没反应的开关。
        toast.error(
          "浏览器阻止了本站的通知",
          "请在地址栏左侧的站点设置里把「通知」改成允许，然后回来重新打开这个开关",
        );
      } else {
        toast.error("这个浏览器不支持网页通知", "换用 Chrome / Edge / Firefox 的桌面版可以使用");
      }
    });
  };

  const initial = (user?.email ?? "?").slice(0, 1).toUpperCase();

  return (
    <header className={styles.topbar}>
      <Link className={styles.brand} to="/">
        <span className={styles.brandMark}>
          <BrandMark size={22} />
        </span>
        <span className={styles.brandName}>VideoTranscriber</span>
      </Link>
      <div className={styles.spacer} />

      <button
        type="button"
        ref={searchTriggerRef}
        className={styles.searchTrigger}
        onClick={onOpenSearch}
      >
        <SearchIcon size={15} />
        <span className={styles.searchTriggerText}>搜索任务与文稿</span>
        {/* 等宽走 global.css 的 .mono 工具类：快捷键是一串会被逐字读的符号。 */}
        <kbd className={cx(styles.kbd, "mono")}>⌘K</kbd>
      </button>

      <AdminNotifications role={user?.role} onOpenSettings={() => onOpenDialog("ai")} />

      <DropdownMenu
        align="end"
        trigger={
          <button
            type="button"
            ref={avatarTriggerRef}
            className={styles.avatarButton}
            aria-label="账号与设置"
          >
            <span className={styles.avatar} aria-hidden="true">
              {initial}
            </span>
            <ChevronDownIcon size={14} className={styles.chevron} />
          </button>
        }
      >
        <DropdownMenuLabel>{user?.email ?? "已登录"}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => setPasswordOpen(true)}>修改密码</DropdownMenuItem>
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
        <DropdownMenuLabel>通知</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={notice.state === "on"}
          disabled={notice.state === "denied" || notice.state === "unsupported"}
          onCheckedChange={onToggleNotice}
        >
          {notice.state === "denied" || notice.state === "unsupported" ? (
            <BellOffIcon size={16} />
          ) : (
            <BellIcon size={16} />
          )}
          完成时通知我
        </DropdownMenuCheckboxItem>
        {/* 被拒绝 / 不支持时把原因写成菜单里的一行说明。禁用项不可聚焦，
            光把开关置灰等于让用户猜为什么点不动。 */}
        {notice.state === "denied" ? (
          <DropdownMenuLabel>
            浏览器已阻止本站通知，需要在站点设置里改回「允许」
          </DropdownMenuLabel>
        ) : null}
        {notice.state === "unsupported" ? (
          <DropdownMenuLabel>当前浏览器不支持网页通知</DropdownMenuLabel>
        ) : null}

        <DropdownMenuSeparator />
        {/* 低频但必要的两条导入方式。主输入框只收链接与文件，这两条各自
            需要一屏说明与状态，放进菜单再用弹窗承载。 */}
        <DropdownMenuLabel>其他导入方式</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onOpenDialog("record")}>
          <MicIcon size={16} />
          录音转录
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpenDialog("paste")}>
          <CaptionIcon size={16} />
          粘贴字幕导入
        </DropdownMenuItem>

        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onOpenDialog("ai")}>
          <SparkIcon size={16} />
          模型设置
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpenDialog("storage")}>
          <DatabaseIcon size={16} />
          数据与空间
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpenDialog("extension")}>
          <PuzzleIcon size={16} />
          浏览器扩展
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpenDialog("mcp")}>
          <LinkIcon size={16} />
          连接 AI 工具
        </DropdownMenuItem>
        {user?.role === "admin" ? (
          <DropdownMenuItem onSelect={() => void navigate("/admin")}>
            <ShieldIcon size={16} />
            站长后台
          </DropdownMenuItem>
        ) : null}

        <DropdownMenuSeparator />
        <DropdownMenuItem danger disabled={signOut.pending} onSelect={() => void signOut.run()}>
          <LogoutIcon size={16} />
          {signOut.pending ? "正在退出…" : "退出登录"}
        </DropdownMenuItem>
      </DropdownMenu>

      {/* 主题标记只在图标上体现不够，读屏用户需要一句话。 */}
      <span
        aria-live="polite"
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          overflow: "hidden",
          clip: "rect(0 0 0 0)",
          whiteSpace: "nowrap",
        }}
      >
        {`外观：${THEME_LABEL[preference]}`}
      </span>
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} returnFocusRef={avatarTriggerRef} />
    </header>
  );
}
