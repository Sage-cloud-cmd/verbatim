/**
 * 转录工具 —— 搜索、翻译、译文显隐、智能分段、键盘说明的**唯一**入口。
 *
 * 它长在**面板头那一行里**（由 TranscriptPanel 渲染），不再是粘在正文上沿的
 * 第二条工具条。原来「面板头 + 指挥条 + 键盘说明」三行叠在正文上方，
 * 1440×900 下正文只剩九句话；这三行说的又都是同一块内容的事，本就该并成一行。
 *
 * 两态，与老实现同一个思路（static/detail.js:686 openSearch，已删除）：
 *   浏览态：搜索 + 翻译组 + 译文显隐 + ⋯ 菜单
 *   搜索态：整条让给搜索框与命中导航
 * 两态高度相同，所以切换时面板头不跳、下面的转录也不位移。
 *
 * ── 这一行**只有一种形态**（本次改造）────────────────────────────────
 *
 * 上一版按容器宽度分五档降级（627 / 587 / 550 / 464 / 335px）：句数、「翻译」
 * 二字、译文与分段的标签、键盘按钮、语言角标依次消失。左栏本来就是让用户拖的
 * （32%–58%），于是拖一次分栏这一行要变五次形状——用户的原话是「每缩小一点就
 * 变换个形态，很不流畅，也不跟手」。降级本身没写错，错在**这一行不该有第二种
 * 形态**：宽度是连续的，形态是离散的，两者一挂钩，手就跟不上了。
 *
 * 现在的规则只有一条：**任何宽度下都是同一排图标**。
 *   [🔍] 搜索        —— 放大镜是通用符号；「此刻还有一条搜索开着」由 data-on 面色说
 *   [🌐 EN ▾] 翻译   —— 语言角标是**状态**不是标签，任何宽度都不撤；进行中时主按钮
 *                       变停止键，进度也压成同一格里的 `12/80` 角标，绝不换成会换行的文字
 *   [👁] 译文显隐    —— 只在有译文时出现（内容驱动，与宽度无关；审计 B4 要求它常驻这一行）
 *   [⋯] 更多        —— 智能分段（勾选项，勾选态就是「当前已是 AI 分段」）+ 键盘快捷键
 * 每颗按钮的全名都由 aria-label 与 Tooltip 承担，一个像素都不占。
 * 键盘说明从「一颗按钮的 hover 气泡」搬进这张菜单：触屏没有 hover，
 * 那份说明在触屏上从来就没出现过，进了菜单才是所有人都够得着。
 * 搜索打开时 tab 让位给搜索框——**任何宽度都让**，因为开搜索是用户自己按的，
 * 那是一次表态，不是版面替他做的决定。
 *
 * ── 这里修掉的缺陷 ────────────────────────────────────────────────────
 *
 * **B4：切换译文显隐的 in-flight 保护形同虚设。** 老实现把「隐藏译文/显示译文」
 * 放在 ⋯ 菜单里，点下去菜单立刻关闭，那颗 `toggle.disabled=true` 的按钮跟着从
 * DOM 里消失——保护的是一个已经不存在的元素。修法与 T2 修「存入 Obsidian」
 * 相同：**把动作挂在不会消失的宿主上**。这里它是指挥条上一颗常驻按钮，
 * 进行中时它本人变成 loading 态，第二次点击真的点不动。
 *
 * **C：window.prompt 自定义翻译语言。** 换成 Dialog + Field，
 * 并且在提交之前就按服务端 `normalize_target_lang` 的规则把输入压成单行、
 * 截到 24 字——用户看到的就是真正会被发出去的那个词。
 *
 * **G：控件尺寸。** 全部走 Button size="sm"（≥32px，粗指针下 ≥44px），
 * 没有一个 23×23 的图标按钮，也没有任何东西靠 hover 才显形。
 */
import { Fragment, useCallback, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "../components/DropdownMenu";
import { Field } from "../components/Field";
import { useToast } from "../components/Toast";
import { Tooltip } from "../components/Tooltip";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { aiHeaders } from "../api/ai";
import { smartParagraphs as requestSmartParagraphs, type TaskDetail } from "../api/detail";
import type { CurrentUser } from "../api/session";
import { formatTimecode } from "../detail/format";
import { usePlayback } from "../detail/playback";
import { patchTask } from "../detail/useDetailTask";
import { cx } from "../lib/cx";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  EyeIcon,
  EyeOffIcon,
  FilterIcon,
  GlobeIcon,
  MoreIcon,
  RenameIcon,
  SearchIcon,
  SparkIcon,
  StopIcon,
} from "../design/icons";
import { PLAYBACK_RATES, rateLabel } from "../player/rate";
import { hitCountLabel } from "./search";
import {
  languageBadge,
  languageLabel,
  normalizeCustomLanguage,
  sameLanguage,
  TRANSLATE_LANGS,
} from "./translate";
import { useTranslation } from "./useTranslation";
import type { TranscriptSearch } from "./useTranscriptSearch";
import styles from "./transcript.module.css";

export interface TranscriptToolsProps {
  task: TaskDetail;
  search: TranscriptSearch;
  /** 当前视图下搜索框里该写什么。由面板按视图算好传进来。 */
  searchPlaceholder: string;
  /** 用户选定的翻译目标语言（偏好键 vt-translate-lang，按账号分区）。 */
  lang: string;
  onLang: (code: string) => void;
  /** 用于取用户自己的 AI Key。见 api/ai.ts。 */
  user: CurrentUser | undefined;
  /** 跟随播放滚动的长期开关（偏好键 vt-transcript-follow，按账号分区）。 */
  followEnabled: boolean;
  onFollowEnabled: (next: boolean) => void;
  /**
   * 「当前这一句」的两个动作。null = 用户还没点过任何一句。
   *
   * 它们住在这张菜单里而不是正文里：正文不放常驻控件（前两版一个压住最后一行、
   * 一个把阅读密度压掉两成）。而**必须有一个看得见的入口**——鼠标有双击、
   * 键盘有 F2，手指两样都没有，删光就等于触屏用户没法改错字。
   */
  currentStart: number | null;
  onEditCurrent: (() => void) | null;
  onCopyCurrent: (() => void) | null;
  /**
   * 展开 / 收起当前这一段。null = 这一段没长到需要折叠（>20 句才折）。
   * 超长段被折成 6 行，不给一个手动入口就只能靠「搜到段内的词」才展得开。
   */
  onToggleExpandCurrent: (() => void) | null;
  currentExpanded: boolean;
}

export function TranscriptTools({
  task,
  search,
  searchPlaceholder,
  lang,
  onLang,
  user,
  followEnabled,
  onFollowEnabled,
  currentStart,
  onEditCurrent,
  onCopyCurrent,
  onToggleExpandCurrent,
  currentExpanded,
}: TranscriptToolsProps) {
  const client = useQueryClient();
  const toast = useToast();
  const [customOpen, setCustomOpen] = useState(false);
  const [customValue, setCustomValue] = useState("");
  const [customError, setCustomError] = useState<string | undefined>(undefined);

  const headers = useMemo(() => aiHeaders(user), [user]);
  const translation = useTranslation({ task, lang, aiHeaders: headers });
  // 能力标志与播放器读同一处（seek 契约的 context），不在这里第二次判断平台：
  // B 站读不到当前时间所以没有 ←/→，抖音连播放暂停都不归我们管。
  const { canControl, canNudge, canRate, rate, setRate } = usePlayback();

  const usable = task.status === "success" && Boolean(task.segments?.length);
  const aiParagraphs = Boolean(task.paragraphs?.length);

  /**
   * 智能分段。一次性操作，走 useAsyncAction —— 加载态与防重复由它统一提供，
   * 不必像老实现那样自己写 `btn.disabled=true` 再记得在 finally 里还原。
   */
  const smart = useAsyncAction(
    async () => {
      const result = await requestSmartParagraphs(task.id, headers);
      // 只换 paragraphs 一个字段：segments 引用不变，正文不重建，
      // 用户展开过的段落也不会被折回去。
      patchTask(client, task.id, { paragraphs: result.paragraphs ?? [] });
      return result;
    },
    {
      successMessage: (result) => `已按语义分成 ${result.count} 段`,
      errorMessage: (error) => (error instanceof Error ? error.message : "智能分段失败"),
    },
  );

  const chooseLanguage = useCallback(
    (code: string) => {
      if (code === lang) return;
      // 切语言先停掉在飞的这一轮：它的结果属于上一个语言，写进来就串了。
      // 服务端那半边由 translation_generation 保证（见 useTranslation.ts）。
      const wasRunning = translation.pending;
      translation.stop();
      onLang(code);
      toast.success(
        `翻译语言已设为「${languageLabel(code)}」`,
        wasRunning ? "上一轮翻译已停止，点「翻译」开始新的一轮" : "点「翻译」开始",
      );
    },
    [lang, onLang, toast, translation],
  );

  const submitCustom = useCallback(() => {
    const code = normalizeCustomLanguage(customValue);
    if (!code) {
      setCustomError("写一个语言名，例如：法语 / Español / 粤语");
      return;
    }
    setCustomError(undefined);
    setCustomOpen(false);
    setCustomValue("");
    chooseLanguage(code);
  }, [customValue, chooseLanguage]);

  const total = search.hits.length;
  // 搜索按钮全宽度只留图标，所以「现在搜的是什么、找到几处」必须由这句话承担：
  // 它同时是 aria-label 和提示气泡的内容。
  const searchLabel = search.query
    ? `在转录里搜索（⌘F）· 当前「${search.query}」，${hitCountLabel(search.index, total)}`
    : "在转录里搜索（⌘F）";
  const label = languageLabel(lang);
  const badge = languageBadge(lang);
  /**
   * 目标语言与转录本身是同一种（默认状态下的中文转录就是这样）。
   * 此时「翻译」是一颗空操作按钮：实测点下去等 2.5 秒，换来一句
   * 「转录本身就是简体中文，没有调用翻译模型」。所以这一格改成
   * 「选择翻译语言」——它直接打开语言菜单，把用户送到真正该做的那一步。
   */
  const noop = sameLanguage(task.language, lang);

  /**
   * 语言菜单的内容。两个触发器共用同一份：常态下是「翻译」右边那颗 ▾，
   * 空操作态下是「翻译」本身。两处各写一份就会出现「换语言的入口有两种内容」。
   */
  const languageMenu = (
    <>
      <DropdownMenuLabel>翻译成</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={lang} onValueChange={chooseLanguage}>
        {TRANSLATE_LANGS.map((item) => (
          <DropdownMenuRadioItem key={item.code} value={item.code} closeOnSelect>
            {item.label}
          </DropdownMenuRadioItem>
        ))}
        {/* 自定义语言也要出现在单选组里，否则选中态没有落点。 */}
        {TRANSLATE_LANGS.every((item) => item.code !== lang) ? (
          <DropdownMenuRadioItem value={lang} closeOnSelect>
            {lang}
          </DropdownMenuRadioItem>
        ) : null}
      </DropdownMenuRadioGroup>
      {noop ? (
        <DropdownMenuLabel>
          这条转录本身就是{label}，选一种别的语言才会真的翻。
        </DropdownMenuLabel>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onSelect={() => {
          setCustomValue("");
          setCustomError(undefined);
          setCustomOpen(true);
        }}
      >
        自定义语言…
      </DropdownMenuItem>
    </>
  );
  const stopLabel = `停止翻译，已完成 ${translation.progress?.done ?? 0} / ${
    translation.progress?.total ?? 0
  }`;

  return (
    <div
      className={styles.headTools}
      data-mode={search.open ? "search" : "browse"}
      role="group"
      aria-label="转录工具"
    >
      {search.open ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            className={styles.tool}
            icon={<SearchIcon size={15} />}
            aria-label="退出搜索（Esc）"
            onClick={search.closeSearch}
          />
          <div className={styles.searchField}>
            <input
              ref={search.inputRef}
              // 刻意不用 type="search"：Chrome 会给它一个自带的清除按钮和一套
              // 自己的 Esc 行为，跟这里的两级 Esc 打架。
              type="text"
              className={styles.searchInput}
              value={search.input}
              placeholder={searchPlaceholder}
              aria-label="在转录里搜索"
              aria-describedby="transcript-search-count"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => search.setInput(event.target.value)}
              onCompositionStart={search.onCompositionStart}
              onCompositionEnd={search.onCompositionEnd}
              onKeyDown={search.onInputKeyDown}
            />
          </div>
          {/* role=status：命中数变化要被读屏念出来，否则盲用户不知道找到了几处。 */}
          <span
            id="transcript-search-count"
            className={cx(styles.searchCount, "mono")}
            role="status"
            data-none={search.query && !total ? "true" : undefined}
          >
            {search.query ? hitCountLabel(search.index, total) : ""}
          </span>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            className={styles.tool}
            icon={<ChevronUpIcon size={15} />}
            aria-label="上一处命中（Shift+Enter）"
            disabled={total < 2}
            onClick={() => search.goto(-1)}
          />
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            className={styles.tool}
            icon={<ChevronDownIcon size={15} />}
            aria-label="下一处命中（Enter）"
            disabled={total < 2}
            onClick={() => search.goto(1)}
          />
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            className={styles.tool}
            icon={<FilterIcon size={15} />}
            aria-label="只显示有命中的段落"
            aria-pressed={search.filter}
            data-on={search.filter ? "true" : undefined}
            disabled={!total}
            onClick={search.toggleFilter}
          />
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            className={styles.tool}
            icon={<CloseIcon size={15} />}
            aria-label="清空搜索词（Esc）"
            disabled={!search.input}
            onClick={search.clear}
          />
        </>
      ) : (
        <>
          <Tooltip content={searchLabel}>
            <Button
              ref={search.toggleRef}
              variant="ghost"
              size="sm"
              iconOnly
              className={styles.tool}
              icon={<SearchIcon size={15} />}
              data-on={search.query ? "true" : undefined}
              aria-label={searchLabel}
              onClick={search.openSearch}
            />
          </Tooltip>

          {/* 翻译：主按钮 + 换语言。进行中时主按钮变「停止」，
              而不是变灰——一条 500 句的转录要跑几分钟，得给用户一条退路。
              两种形态的构造刻意一样：图标 + 一枚角标。停止态里角标装的是
              `12/80`，不是一句会换行的文字——这一格的宽度只跟状态走，
              不跟容器宽度走。 */}
          <div className={styles.split}>
            {translation.pending ? (
              <Tooltip content={stopLabel}>
                <Button
                  variant="secondary"
                  size="sm"
                  className={cx(styles.splitMain, styles.tool)}
                  icon={<StopIcon size={14} />}
                  aria-label={stopLabel}
                  onClick={translation.stop}
                >
                  {/* 等宽栈刻意不加：这一格里两种形态（`中` / `12/80`）共用同一个
                      盒子，只有其中一种是数字。跳动的进度靠 .langBadge 自己的
                      font-variant-numeric: tabular-nums 定住，够了。 */}
                  <span className={styles.langBadge} aria-hidden="true">
                    {translation.progress?.done ?? 0}/{translation.progress?.total ?? 0}
                  </span>
                </Button>
              </Tooltip>
            ) : noop ? (
              /* 空操作态：目标语言就是转录本身的语言。
                 不发那一次注定什么也不做的请求，直接把语言菜单打开。 */
              <DropdownMenu
                align="start"
                trigger={
                  <Button
                    variant="secondary"
                    size="sm"
                    className={cx(styles.splitMain, styles.tool)}
                    icon={<GlobeIcon size={15} />}
                    disabled={!usable}
                    aria-label={`这条转录本身就是${label}。选择要翻译成的语言`}
                  >
                    <span className={styles.langBadge} aria-hidden="true">
                      {badge}
                    </span>
                  </Button>
                }
              >
                {languageMenu}
              </DropdownMenu>
            ) : (
              /* 「翻译」两个字任何宽度都不出现：🌐 已经说了这是翻译，
                 而角标说的是「点下去会翻成什么」——那是状态，留下的必须是它。
                 整句话由 aria-label 与提示气泡承担。 */
              <Tooltip content={`翻译成${label}`}>
                <Button
                  variant="secondary"
                  size="sm"
                  className={cx(styles.splitMain, styles.tool)}
                  icon={<GlobeIcon size={15} />}
                  disabled={!usable}
                  aria-label={`翻译成${label}`}
                  onClick={translation.start}
                >
                  <span className={styles.langBadge} aria-hidden="true">
                    {badge}
                  </span>
                </Button>
              </Tooltip>
            )}
            <DropdownMenu
              align="start"
              trigger={
                <Button
                  variant="secondary"
                  size="sm"
                  iconOnly
                  className={styles.splitMore}
                  icon={<ChevronDownIcon size={13} />}
                  aria-label={`翻译语言：${label}。换一种语言`}
                />
              }
            >
              {languageMenu}
            </DropdownMenu>
          </div>

          {/* 倍速。
              「听不清就慢一点」是边听边读里每分钟都可能用一次的动作，而原生
              <video> 把它藏在控件条右端那颗齿轮里——iframe 播放器（B 站 /
              YouTube / 抖音）那颗齿轮我们连碰都碰不到。所以它必须是页面自己
              的控件，并且和其余工具排在同一簇里。
              出不出现只看**平台给不给调**（canRate），与容器多宽无关——
              与译文显隐是同一条规则。 */}
          {canRate ? (
            <DropdownMenu
              align="end"
              trigger={
                <Button
                  variant="secondary"
                  size="sm"
                  className={cx(styles.splitMain, styles.tool)}
                  aria-label={`播放倍速 ${rateLabel(rate)}。换一档（[ 慢一档，] 快一档）`}
                >
                  <span className={cx(styles.langBadge, "mono")} aria-hidden="true">
                    {rateLabel(rate)}
                  </span>
                </Button>
              }
            >
              <DropdownMenuLabel>播放倍速</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={String(rate)}
                onValueChange={(next) => setRate(Number(next))}
              >
                {PLAYBACK_RATES.map((item) => (
                  <DropdownMenuRadioItem key={item} value={String(item)} closeOnSelect>
                    {rateLabel(item)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuLabel>快捷键：[ 慢一档 · ] 快一档</DropdownMenuLabel>
            </DropdownMenu>
          ) : null}

          {/* 译文显隐。**常驻**在这一行上，不藏进菜单——这是审计 B4 的修复点。
              出不出现只看「有没有译文」，与容器多宽无关。 */}
          {translation.hasContent ? (
            <Tooltip content={translation.visible ? "隐藏译文" : "显示译文"}>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                className={styles.tool}
                icon={translation.visible ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
                loading={translation.visibilityPending}
                loadingLabel="切换中…"
                aria-label={translation.visible ? "隐藏译文" : "显示译文"}
                onClick={translation.toggleVisible}
              />
            </Tooltip>
          ) : null}

          {/* ⋯ 菜单：这一行上放不下、也不必常驻的两件事。
              · 智能分段：一次性操作，但「当前用的是 AI 分段还是本地分段」是一句
                状态。做成**勾选项**之后这句状态由 aria-checked 说，读屏与色盲
                用户拿到的信息和原来那颗 data-on 按钮完全一样，而且不占版面。
              · 键盘快捷键：原来挂在一颗按钮的 hover 气泡上，触屏根本看不到。
                放进菜单是严格更好的：所有指针类型都够得着。
              菜单触发器沿用本页菜单的一贯做法——只给 aria-label，不套 Tooltip
              （两层 Radix 的 asChild 会互相吃掉 props）。 */}
          <DropdownMenu
            align="end"
            trigger={
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                className={styles.tool}
                icon={<MoreIcon size={16} />}
                aria-label="更多转录工具：分段方式与键盘快捷键"
              />
            }
          >
            <DropdownMenuLabel>
              {currentStart === null ? "这一句（先点正文里的一句话）" : `这一句 ${formatTimecode(currentStart)}`}
            </DropdownMenuLabel>
            <DropdownMenuItem
              disabled={!onEditCurrent}
              onSelect={() => onEditCurrent?.()}
            >
              <RenameIcon size={16} />
              编辑这句
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!onCopyCurrent}
              onSelect={() => onCopyCurrent?.()}
            >
              复制本段
            </DropdownMenuItem>
            {onToggleExpandCurrent ? (
              <DropdownMenuItem onSelect={() => onToggleExpandCurrent()}>
                {currentExpanded ? "收起本段" : "展开本段（这一段被折叠了）"}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuLabel>阅读</DropdownMenuLabel>
            {/* 跟随播放滚动的长期开关。
                「让位」（用户一滚就停止跟随）是**本次会话**的临时状态，恢复
                只要按面板头那颗「回到播放处」或 `.` 键；而这一项是长期表态：
                有人就是只想自己读、永远不要页面自己动。两者分开，
                所以让位不会把这个勾去掉，关掉这个勾也不会每次都要重按一次。 */}
            <DropdownMenuCheckboxItem
              checked={followEnabled}
              onCheckedChange={(next) => onFollowEnabled(next)}
            >
              跟随播放滚动
            </DropdownMenuCheckboxItem>
            <DropdownMenuLabel>
              {followEnabled
                ? "正文会跟着播放位置走；你一滚动就让位，按 . 回到播放处。"
                : "正文不会自己滚动。"}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>分段方式</DropdownMenuLabel>
            <DropdownMenuCheckboxItem
              checked={aiParagraphs}
              disabled={!usable || smart.pending}
              onCheckedChange={() => void smart.run()}
            >
              <SparkIcon size={16} />
              {smart.pending ? "正在按语义分段…" : "智能分段（AI）"}
            </DropdownMenuCheckboxItem>
            <DropdownMenuLabel>
              {aiParagraphs
                ? "当前：AI 语义分段。再点一次会重新分。"
                : "当前：本地算法分段。"}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>键盘快捷键</DropdownMenuLabel>
            <div className={styles.keysBlock}>
              <KeyboardKeys canControl={canControl} canNudge={canNudge} canRate={canRate} />
            </div>
          </DropdownMenu>
        </>
      )}

      {/* 进行中的进度只说给读屏听；看得见的进度在按钮上。 */}
      <span className={styles.srOnly} aria-live="polite">
        {translation.progress
          ? `正在翻译成${label}，已完成 ${translation.progress.done} / ${translation.progress.total}`
          : ""}
        {smart.pending ? "正在按语义重新分段，请稍候" : ""}
      </span>

      <Dialog
        open={customOpen}
        onOpenChange={(next) => {
          setCustomOpen(next);
          if (!next) setCustomError(undefined);
        }}
        size="sm"
        title="翻译成哪种语言"
        description="直接写语言名。服务端会把它原样交给模型，所以写「粤语」「Español」这类人类看得懂的说法即可。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCustomOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={submitCustom}>
              就用这个语言
            </Button>
          </>
        }
      >
        <Field
          label="语言名"
          value={customValue}
          autoFocus
          placeholder="例如：法语 / Español / 粤语"
          hint="最多 24 个字符，多余的会被截掉——这与服务端的处理一致。"
          {...(customError === undefined ? {} : { error: customError })}
          onChange={(value) => {
            setCustomValue(value);
            if (customError) setCustomError(undefined);
          }}
          onSubmit={submitCustom}
        />
      </Dialog>
    </div>
  );
}

/**
 * 快捷键清单。它现在长在 ⋯ 菜单里，不再是一颗只有鼠标才碰得到的气泡按钮。
 *
 * 只列**这个平台真的做得到的**：B 站读不到当前时间，所以它没有 ←/→；
 * 抖音的播放暂停归官方嵌入页管，所以它连空格都没有。写上去按了没反应，
 * 用户会以为整页的快捷键都坏了——这条判断原先长在播放器那行说明里，
 * 现在跟着说明一起搬到这里。能力标志只有一处来源（usePlayback），
 * 换个宿主不等于换一套判断。
 */
function KeyboardKeys({
  canControl,
  canNudge,
  canRate,
}: {
  canControl: boolean;
  canNudge: boolean;
  canRate: boolean;
}) {
  const rows: Array<[ReactNode, string]> = [
    [
      <>
        <kbd>↑</kbd> / <kbd>↓</kbd>
      </>,
      "上一句 / 下一句",
    ],
    [
      <>
        <kbd>PgUp</kbd> / <kbd>PgDn</kbd>
      </>,
      "上一段 / 下一段",
    ],
    [<kbd>Enter</kbd>, "跳到这一句"],
    [<kbd>F2</kbd>, "编辑这一句"],
  ];
  rows.push([<kbd>.</kbd>, "回到正在播的这一句"]);
  if (canControl) rows.push([<kbd>空格</kbd>, "播放 / 暂停"]);
  if (canNudge) {
    rows.push([
      <>
        <kbd>←</kbd> / <kbd>→</kbd>
      </>,
      "快退 / 快进 5 秒",
    ]);
  }
  if (canRate) {
    rows.push([
      <>
        <kbd>[</kbd> / <kbd>]</kbd>
      </>,
      "慢一档 / 快一档",
    ]);
  }
  return (
    <div className={styles.keys}>
      {rows.map(([combo, what]) => (
        <Fragment key={what}>
          <span className={styles.keysCombo}>{combo}</span>
          <span>{what}</span>
        </Fragment>
      ))}
    </div>
  );
}
