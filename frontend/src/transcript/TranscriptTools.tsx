/**
 * 转录指挥条 —— 搜索、翻译、译文显隐、智能分段的**唯一**入口。
 *
 * 两态，与老实现同一个思路（static/detail.js:686 openSearch）：
 *   浏览态：搜索入口 + 翻译组 + 智能分段
 *   搜索态：整行让给搜索框
 * 两态行高相同，所以切换时下面的转录不位移。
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
import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "../components/DropdownMenu";
import { Field } from "../components/Field";
import { useToast } from "../components/Toast";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { aiHeaders } from "../api/ai";
import { smartParagraphs as requestSmartParagraphs, type TaskDetail } from "../api/detail";
import type { CurrentUser } from "../api/session";
import { patchTask } from "../detail/useDetailTask";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  EyeIcon,
  EyeOffIcon,
  FilterIcon,
  GlobeIcon,
  SearchIcon,
  SparkIcon,
  StopIcon,
} from "../design/icons";
import { hitCountLabel } from "./search";
import {
  languageBadge,
  languageLabel,
  normalizeCustomLanguage,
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
}

export function TranscriptTools({
  task,
  search,
  searchPlaceholder,
  lang,
  onLang,
  user,
}: TranscriptToolsProps) {
  const client = useQueryClient();
  const toast = useToast();
  const [customOpen, setCustomOpen] = useState(false);
  const [customValue, setCustomValue] = useState("");
  const [customError, setCustomError] = useState<string | undefined>(undefined);

  const headers = useMemo(() => aiHeaders(user), [user]);
  const translation = useTranslation({ task, lang, aiHeaders: headers });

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
  const label = languageLabel(lang);
  const badge = languageBadge(lang);

  return (
    <div
      className={styles.commandBar}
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
            className={styles.searchCount}
            role="status"
            data-none={search.query && !total ? "true" : undefined}
          >
            {search.query ? hitCountLabel(search.index, total) : ""}
          </span>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<ChevronUpIcon size={15} />}
            aria-label="上一处命中（Shift+Enter）"
            disabled={total < 2}
            onClick={() => search.goto(-1)}
          />
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<ChevronDownIcon size={15} />}
            aria-label="下一处命中（Enter）"
            disabled={total < 2}
            onClick={() => search.goto(1)}
          />
          <Button
            variant="ghost"
            size="sm"
            iconOnly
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
            icon={<CloseIcon size={15} />}
            aria-label="清空搜索词（Esc）"
            disabled={!search.input}
            onClick={search.clear}
          />
        </>
      ) : (
        <>
          <Button
            ref={search.toggleRef}
            variant="ghost"
            size="sm"
            icon={<SearchIcon size={15} />}
            aria-label="在转录里搜索（⌘F）"
            onClick={search.openSearch}
          >
            {search.query ? `搜索 · ${hitCountLabel(search.index, total)}` : "搜索"}
          </Button>

          <span className={styles.commandGap} />

          {/* 翻译：主按钮 + 换语言。进行中时主按钮变「停止」，
              而不是变灰——一条 500 句的转录要跑几分钟，得给用户一条退路。 */}
          <div className={styles.split}>
            {translation.pending ? (
              <Button
                variant="secondary"
                size="sm"
                className={styles.splitMain}
                icon={<StopIcon size={14} />}
                aria-label={`停止翻译，已完成 ${translation.progress?.done ?? 0} / ${
                  translation.progress?.total ?? 0
                }`}
                onClick={translation.stop}
              >
                停止 · {translation.progress?.done ?? 0}/{translation.progress?.total ?? 0}
              </Button>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                className={styles.splitMain}
                icon={<GlobeIcon size={15} />}
                disabled={!usable}
                aria-label={`翻译成${label}`}
                onClick={translation.start}
              >
                翻译
                <span className={styles.langBadge} aria-hidden="true">
                  {badge}
                </span>
              </Button>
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
            </DropdownMenu>
          </div>

          {/* 译文显隐。**常驻**在指挥条上，不藏进菜单——这是审计 B4 的修复点。 */}
          {translation.hasContent ? (
            <Button
              variant="ghost"
              size="sm"
              icon={translation.visible ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
              loading={translation.visibilityPending}
              loadingLabel="切换中…"
              aria-label={translation.visible ? "隐藏译文" : "显示译文"}
              onClick={translation.toggleVisible}
            >
              {translation.visible ? "隐藏译文" : "显示译文"}
            </Button>
          ) : null}

          <span className={styles.commandGap} />

          <Button
            variant="ghost"
            size="sm"
            icon={<SparkIcon size={15} />}
            loading={smart.pending}
            loadingLabel="分段中…"
            disabled={!usable}
            aria-label={
              aiParagraphs
                ? "重新用 AI 按语义分段（当前已是 AI 分段）"
                : "用 AI 按语义分段（当前是本地算法分段）"
            }
            onClick={() => void smart.run()}
          >
            智能分段
          </Button>
          <span className={styles.paraMode} data-ai={aiParagraphs ? "true" : undefined}>
            {aiParagraphs ? "AI 分段" : "本地分段"}
          </span>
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
