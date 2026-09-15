/**
 * /admin —— 站长后台。
 *
 * 版面：一条顶栏 + 一排分区药丸 + 一列最宽 1120px 的内容，与工作台同一条基线。
 * 老后台是「左侧栏 + 右内容」，而侧栏在窄屏要靠一个汉堡键推出来，
 * 于是同一组导航有两套实现、两套状态。这里只有一排药丸，窄屏自己折行。
 *
 * 分区用 hash 路由（#overview / #users / #access / #shared-ai / #audit），
 * 与老后台保持同一组地址：站长收藏的 `/admin#users` 仍然落在同一个分区。
 *
 * ⚠ 这一页**只看得到账号元数据**。会员的任务标题、转录、笔记、问答从来不经过
 * `/api/admin/*`（见 tests/test_admin_privacy.py），所以这里也无从显示，
 * 更不许为了「方便」去调任务接口把它们捞出来。
 */
import { ChangePasswordDialog } from "../dialogs/ChangePasswordDialog";
import { useCallback, useEffect, useRef, useState } from "react";

import { logout } from "../api/session";
import { BrandMark } from "../brand/BrandMark";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "../components/DropdownMenu";
import { ArrowLeftIcon, ChevronDownIcon, LogoutIcon } from "../design/icons";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import {
  countByStatus,
  SECTIONS,
  SECTION_LABEL,
  sectionFromHash,
  type SectionId,
} from "./adminState";
import { AccessSection } from "./AccessSection";
import { AuditSection } from "./AuditSection";
import { ExtensionSection } from "./ExtensionSection";
import { OverviewSection } from "./OverviewSection";
import { SharedAiSection } from "./SharedAiSection";
import { UsersSection } from "./UsersSection";
import { useMe, useRefreshOverviewOnVisible, useUsers } from "./useAdminData";
import styles from "./admin.module.css";

export function AdminPage() {
  const [passwordOpen, setPasswordOpen] = useState(false);
  const accountRef = useRef<HTMLButtonElement>(null);
  const me = useMe();
  const users = useUsers();
  const [section, setSection] = useState<SectionId>(() =>
    sectionFromHash(window.location.hash),
  );
  /**
   * 「渲染完之后把焦点放到这里」。与登录页的 focusTarget 同一条理由：
   * 方向键换分区时不能在事件处理器里直接 focus()，那时目标药丸还没重渲染完。
   */
  const [focusTarget, setFocusTarget] = useState<string | null>(null);

  useEffect(() => {
    const onHashChange = () => setSection(sectionFromHash(window.location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (!focusTarget) return;
    document.getElementById(focusTarget)?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  useRefreshOverviewOnVisible();

  const go = useCallback((next: SectionId) => {
    setSection(next);
    if (window.location.hash !== `#${next}`) {
      window.history.pushState({ section: next }, "", `#${next}`);
    }
  }, []);

  // 浏览器的前进 / 后退。pushState 不会触发 hashchange，必须自己听 popstate。
  useEffect(() => {
    const onPop = () => setSection(sectionFromHash(window.location.hash));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const signOut = useAsyncAction(
    async () => {
      await logout();
      window.location.assign("/login");
    },
    { silent: true },
  );

  const pending = countByStatus(users.data ?? [], "pending");
  const initial = (me.data?.email ?? "?").slice(0, 1).toUpperCase();

  return (
    <div className={styles.page}>
      <header className={styles.topbar}>
        <div className={styles.brand}>
          <span className={styles.brandMark} aria-hidden="true">
            <BrandMark size={22} />
          </span>
          <span className={styles.brandName}>管理后台</span>
        </div>
        {/* 两颗动作包成一组，而不是与品牌平级地摊在顶栏里。
            平级时窄屏折的是**最后一个**：≤400px 下「返回工作台」留在第一行
            右端、头像单独掉到第二行左端，看起来像品牌旁边多长出一个元素。
            包成一组之后它们只会整组折行，落在第二行仍然靠右，
            与宽屏时的位置关系一致；断点交给浏览器，不用再猜一个像素值。 */}
        <div className={styles.topbarActions}>
          {/* 真链接：中键新开、复制链接、读屏的 link 角色都靠它。 */}
          <a className={styles.backLink} href="/" data-press="lift">
            <ArrowLeftIcon size={14} />
            返回工作台
          </a>

          <DropdownMenu
            align="end"
            trigger={
              <button ref={accountRef} type="button" className={styles.avatarButton} aria-label="账号与设置">
                <span className={styles.avatar} aria-hidden="true">
                  {initial}
                </span>
                <ChevronDownIcon size={14} className={styles.chevron} />
              </button>
            }
          >
            <DropdownMenuLabel>{me.data?.email ?? "已登录"}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => setPasswordOpen(true)}>修改密码</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem danger disabled={signOut.pending} onSelect={() => void signOut.run()}>
              <LogoutIcon size={16} />
              {signOut.pending ? "正在退出…" : "退出登录"}
            </DropdownMenuItem>
          </DropdownMenu>
        </div>
      </header>

      <main className={styles.main}>
        <div className={styles.wrap}>
          <div className={styles.tabs} role="tablist" aria-label="后台分区">
            {SECTIONS.map((id, index) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`admin-tab-${id}`}
                aria-selected={section === id}
                aria-controls="admin-panel"
                // roving tabindex：整组只占一个 Tab 位。
                tabIndex={section === id ? 0 : -1}
                className={cx(styles.tab, section === id && styles.tabActive)}
                data-press="lift"
                onClick={() => go(id)}
                onKeyDown={(event) => {
                  const move = (next: number) => {
                    const target = SECTIONS[(next + SECTIONS.length) % SECTIONS.length];
                    if (!target) return;
                    event.preventDefault();
                    go(target);
                    // 焦点要跟着选中的那一枚走，否则按一次方向键之后 Tab 从头开始。
                    setFocusTarget(`admin-tab-${target}`);
                  };
                  if (event.key === "ArrowRight" || event.key === "ArrowDown") move(index + 1);
                  else if (event.key === "ArrowLeft" || event.key === "ArrowUp") move(index - 1);
                  else if (event.key === "Home") move(0);
                  else if (event.key === "End") move(SECTIONS.length - 1);
                }}
              >
                {SECTION_LABEL[id]}
                {/* 待审核数是站长打开这一页的第一目的，直接挂在药丸上。
                    数字本身也要念得出来，所以给它一个可读的无障碍名。 */}
                {id === "users" && pending > 0 ? (
                  <em className={cx(styles.tabBadge, "mono")} aria-label={`${pending} 个待审核`}>
                    {pending}
                  </em>
                ) : null}
              </button>
            ))}
          </div>

          <div id="admin-panel" role="tabpanel" aria-labelledby={`admin-tab-${section}`}>
            {section === "overview" ? <OverviewSection /> : null}
            {section === "users" ? <UsersSection currentUserId={me.data?.id ?? null} /> : null}
            {section === "access" ? <AccessSection /> : null}
            {section === "shared-ai" ? <SharedAiSection /> : null}
            {section === "extension" ? <ExtensionSection /> : null}
            {section === "audit" ? <AuditSection /> : null}
          </div>
        </div>
      </main>
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} returnFocusRef={accountRef} />
    </div>
  );
}
