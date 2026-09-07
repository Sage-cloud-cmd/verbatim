/**
 * AI 笔记面板（T4）—— 右栏「AI 笔记」这一 tab 的全部内容。
 *
 * ── 这一块要解决的核心问题：状态太多 ──────────────────────────────────
 * 任务可能没转录成功；笔记可能没有；有的那份可能只是本地机械提纲；后台可能
 * 正跑着一个长视频任务；那个任务可能已经失败；用户还可能正在编辑。老详情页把
 * 这些判断散在六处，出现过「后台在跑，界面却邀请你再生成一次」这种自相矛盾的
 * 画面。这里把判定收进 `notesState.ts` 的**一个纯函数**，界面只 switch 一次。
 *
 * ── 生成有两条路，用户不需要知道自己走了哪条 ────────────────────────
 * 短内容同步返回 200，长内容 202 转后台。前端不问长短，只看服务端给的是哪一种，
 * 202 就把那张单据挂上轮询（1500ms，落定即停）。**刷新页面也接得上**——
 * 进面板先拉一次 job，后台任务的真相在服务端而不是这一次页面会话里。
 *
 * ── 反馈只有一条通道 ─────────────────────────────────────────────────
 * 409 / 429 / 502 的具体原因由服务端给（它分得清是字幕变了还是笔记在别处被改过），
 * 前端**原样转达进 toast**，不在界面上再写一遍同样的话，也不自己编一句概括。
 * 唯一的例外是编辑器里那条「刷新后再试」——它不是重复说明，是一条能动手的出路。
 *
 * ── 视觉 ────────────────────────────────────────────────────────────
 * 与目标稿右栏一致：粗体笔记标题 → 等宽元信息行 → 56×3 的短墨杠 → 正文
 * （行内时间戳是可点的胶囊）→ 2px 墨线 → 一排描边操作按钮。
 * 饱和填充按配给制只给一处（空状态里的「生成笔记」是这一块唯一的主操作）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import {
  DropdownMenu,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "../components/DropdownMenu";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { hasPersonalAIConfig } from "../api/ai";
import type { TaskDetail } from "../api/detail";
import type { CurrentUser } from "../api/session";
import { canUseContent, statusExplanation } from "../detail/format";
import { useHealth } from "../detail/useDetailTask";
import { ChevronDownIcon, RenameIcon, RetryIcon, SparkIcon } from "../design/icons";
import { cx } from "../lib/cx";
import { NoteBody } from "./NoteBody";
import { NotesEditor } from "./NotesEditor";
import {
  deriveNotesView,
  jobPercent,
  jobStageLabel,
  splitNoteHeading,
  templateLabel,
  NOTE_TEMPLATES,
  type NoteTemplate,
} from "./notesState";
import { useSummary } from "./useSummary";
import styles from "./notes.module.css";

export interface NotesPanelProps {
  task: TaskDetail;
  user: CurrentUser | undefined;
}

export function NotesPanel({ task, user }: NotesPanelProps) {
  const health = useHealth();
  const summary = useSummary(task, user);

  const [template, setTemplate] = useState<NoteTemplate>("general");
  const [editing, setEditing] = useState(false);
  /** 从「重新生成」菜单里选中、等待二次确认的那个模板。 */
  const [armedTemplate, setArmedTemplate] = useState<NoteTemplate | null>(null);

  const view = deriveNotesView(task, summary.job, {
    generating: summary.generating,
    editing,
  });

  /**
   * 级联失效的**具体**说法。
   *
   * 在别处（转录正文）改一句话，服务端会把笔记、章节、导图一并清空。此时这一栏
   * 会突然从「有笔记」变成空的。只说「还没有 AI 笔记」是在说谎——它刚才明明有。
   * 判据是「面板开着的这段时间里 content_revision 涨了」：涨过、且现在没笔记，
   * 就说清楚是被自己的编辑清掉的。面板刚打开、不知道之前是什么样时，
   * 老老实实显示普通空状态。
   */
  const revisionRef = useRef(task.content_revision);
  const [cascaded, setCascaded] = useState(false);
  useEffect(() => {
    if (task.summary_md) {
      setCascaded(false);
      revisionRef.current = task.content_revision;
      return;
    }
    if (task.content_revision !== revisionRef.current) {
      revisionRef.current = task.content_revision;
      setCascaded(true);
    }
  }, [task.content_revision, task.summary_md]);

  // 笔记没了（级联失效、或换了一条任务）时把编辑器收掉，
  // 否则编辑器会挂在一份已经不存在的文本上。
  useEffect(() => {
    if (!task.summary_md) setEditing(false);
  }, [task.summary_md]);

  const usable = canUseContent(task);
  /**
   * 这次生成大概率拿不到 AI：本站没开共享 AI，用户也没填自己的 key。
   * 服务端此时不会报错，而是**静默返回一份本地确定性提纲**。事先说一句，
   * 比事后让人纳闷「这就是 AI 写的？」要好。注意这不拦路——本地提纲也有用。
   */
  const localOnly =
    health.data?.shared_ai?.enabled === false && !hasPersonalAIConfig(user);

  const generate = summary.generate;
  const runGenerate = useCallback(
    (next: NoteTemplate) => {
      setArmedTemplate(null);
      setEditing(false);
      setTemplate(next);
      generate(next);
    },
    [generate],
  );

  const copy = useAsyncAction(
    async () => {
      await navigator.clipboard.writeText(task.summary_md);
    },
    { successMessage: "笔记已复制", errorMessage: "复制失败，浏览器没有给到剪贴板权限" },
  );

  const save = summary.save;
  const onSave = useCallback(
    (text: string) => {
      void save(text).then((ok) => {
        if (ok) setEditing(false);
      });
    },
    [save],
  );

  const { heading, body } = useMemo(
    () => splitNoteHeading(task.summary_md),
    [task.summary_md],
  );

  const segmentCount = task.segments.length;

  /* ── 分支渲染。判定已经在 deriveNotesView 做完，这里不再有第二次判断。 ── */

  if (view === "disabled") {
    return (
      <div className={styles.panel}>
        <StateHead title="还不能生成笔记" />
        <p className={styles.lead}>{statusExplanation(task)}</p>
        <Button variant="primary" disabled className={styles.disabledAction}>
          生成笔记
        </Button>
      </div>
    );
  }

  if (view === "generating_sync") {
    return (
      <div className={styles.panel}>
        <StateHead title="正在生成笔记" />
        <p className={styles.lead}>
          正在把 {segmentCount} 句转录读成一份 {templateLabel(template)}笔记。
        </p>
        <div className={styles.progressCard} role="status">
          <span className={styles.progressStage}>综合整段转录</span>
          <span className={styles.progressTrack} aria-hidden="true">
            <span className={cx(styles.progressFill, styles.progressPulse)} />
          </span>
        </div>
      </div>
    );
  }

  if (view === "generating_background") {
    const job = summary.job;
    const percent = jobPercent(job);
    const total = job?.total_steps ?? 0;
    const done = job?.completed_steps ?? 0;
    return (
      <div className={styles.panel}>
        <StateHead title="正在后台生成" />
        <p className={styles.lead}>
          视频较长，服务端把转录分成 {total || "若干"} 步分析后再综合。
          这一页会自己更新，可以先去看别的。
        </p>
        <div className={styles.progressCard}>
          <span className={styles.progressStage}>{jobStageLabel(job)}</span>
          <span
            className={styles.progressTrack}
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="AI 笔记生成进度"
          >
            <span className={styles.progressFill} style={{ width: `${percent}%` }} />
          </span>
          <span className={cx(styles.progressMeta, "mono")}>
            {done}/{total || "?"} 步 · {percent}%
          </span>
        </div>
      </div>
    );
  }

  if (view === "job_failed") {
    return (
      <div className={styles.panel}>
        <StateHead title="这次生成没成功" />
        {/* 失败原因用服务端的原话：它知道是超时、限流还是内容变了，我们不知道。 */}
        <p className={styles.noticeBand} role="status">
          {summary.job?.error || "后台生成失败，原有笔记未被覆盖"}
        </p>
        <p className={styles.lead}>
          已完成的分段分析会被复用，重新生成不必从头再来。
        </p>
        <div className={styles.actions}>
          <Button
            variant="primary"
            icon={<RetryIcon size={14} />}
            disabled={summary.cooling}
            onClick={() => runGenerate(template)}
          >
            重新生成
          </Button>
          <TemplateMenu value={template} onChange={setTemplate} />
        </div>
      </div>
    );
  }

  if (view === "empty") {
    return (
      <div className={styles.panel}>
        <StateHead title="还没有 AI 笔记" />
        <p className={styles.lead}>
          {cascaded
            ? "转录已修改，之前的笔记已失效，重新生成即可。"
            : `AI 会通读这 ${segmentCount} 句转录，写成带时间戳的结构化笔记。`}
        </p>
        {localOnly ? (
          <p className={styles.hintLine} role="status">
            本站没有可用的 AI，这次会给你一份确定性的本地提纲。
          </p>
        ) : null}
        <div className={styles.actions}>
          <Button
            variant="primary"
            icon={<SparkIcon size={14} />}
            loading={summary.generating}
            loadingLabel="生成中…"
            disabled={!usable || summary.cooling}
            onClick={() => runGenerate(template)}
          >
            生成笔记
          </Button>
          <TemplateMenu value={template} onChange={setTemplate} />
        </div>
      </div>
    );
  }

  if (view === "editing") {
    return (
      <div className={styles.panel}>
        <NotesEditor
          initial={task.summary_md}
          saving={summary.saving}
          conflict={summary.conflict}
          onSave={onSave}
          onCancel={() => {
            summary.clearConflict();
            setEditing(false);
          }}
          onRefresh={summary.refresh}
        />
      </div>
    );
  }

  /* ── ready / local_fallback：同一副版面，前者多一条通告条。 ───────────── */
  return (
    <article className={styles.panel}>
      <h3 className={styles.noteTitle}>{heading || task.title}</h3>
      <p className={cx(styles.noteMeta, "mono")}>
        依据 {segmentCount} 句转录生成 · 全文 {task.summary_md.length} 字
      </p>
      {/* 目标稿里标题与正文之间是一道短墨杠，不是分隔线——它属于排版而不是分区。 */}
      <div className={styles.rule} aria-hidden="true" />

      {view === "local_fallback" ? (
        <div className={styles.fallbackBand} role="status">
          <p className={styles.fallbackText}>
            AI 笔记尚未生成成功，下面是本地临时提纲。
          </p>
          <Button
            size="sm"
            icon={<SparkIcon size={14} />}
            loading={summary.generating}
            loadingLabel="生成中…"
            disabled={summary.cooling}
            onClick={() => runGenerate(template)}
          >
            用 AI 重新生成
          </Button>
        </div>
      ) : null}

      {summary.job?.status === "failed" ? (
        // 有笔记时失败不占满整块：这份旧笔记仍然能读，别拿一张红卡片把它盖住。
        <p className={styles.noticeBand} role="status">
          上一次重新生成没成功：{summary.job.error || "原有笔记未被覆盖"}
        </p>
      ) : null}

      <NoteBody markdown={body} />

      <div className={styles.divider} aria-hidden="true" />
      <div className={styles.actions}>
        <Button size="sm" icon={<RenameIcon size={14} />} onClick={() => setEditing(true)}>
          编辑
        </Button>
        <Button size="sm" loading={copy.pending} onClick={() => void copy.run()}>
          复制
        </Button>
        {armedTemplate ? (
          // 重新生成会覆盖手动编辑过的内容，所以从菜单里选完还要再确认一次。
          // 原生 confirm 在这一页是被禁的（审计 C），这里用内联二次确认。
          <ConfirmAction
            label={`用${templateLabel(armedTemplate)}重新生成`}
            confirmLabel="确认覆盖当前笔记？"
            size="sm"
            autoArm
            onDisarm={() => setArmedTemplate(null)}
            onConfirm={() => runGenerate(armedTemplate)}
          />
        ) : (
          <DropdownMenu
            align="end"
            trigger={
              <Button size="sm" disabled={summary.cooling}>
                重新生成
                <ChevronDownIcon size={12} />
              </Button>
            }
          >
            <DropdownMenuLabel>换一个模板重写</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {NOTE_TEMPLATES.map((item) => (
              <DropdownMenuItem
                key={item.value}
                onSelect={() => setArmedTemplate(item.value)}
              >
                {item.label}
                <span className={styles.menuHint}>{item.hint}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenu>
        )}
      </div>
    </article>
  );
}

/** 空 / 进行中 / 失败三种状态共用的标题 + 短墨杠。 */
function StateHead({ title }: { title: string }) {
  return (
    <>
      <h3 className={styles.noteTitle}>{title}</h3>
      <div className={styles.rule} aria-hidden="true" />
    </>
  );
}

/**
 * 模板选择器。三个模板是**互斥的一个选择**，所以是 radio 组而不是三颗按钮：
 * 读屏软件会念出「已选中」，键盘方向键也能走。选完不关菜单——用户常常要
 * 看一眼三条说明再决定。
 */
function TemplateMenu({
  value,
  onChange,
}: {
  value: NoteTemplate;
  onChange: (next: NoteTemplate) => void;
}) {
  return (
    <DropdownMenu
      align="start"
      trigger={
        <Button size="sm">
          模板：{templateLabel(value)}
          <ChevronDownIcon size={12} />
        </Button>
      }
    >
      <DropdownMenuLabel>总结模板</DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuRadioGroup
        value={value}
        onValueChange={(next) => onChange(next as NoteTemplate)}
      >
        {NOTE_TEMPLATES.map((item) => (
          <DropdownMenuRadioItem key={item.value} value={item.value}>
            {item.label}
            <span className={styles.menuHint}>{item.hint}</span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenu>
  );
}
