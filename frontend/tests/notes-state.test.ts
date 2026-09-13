/**
 * 钉住 AI 笔记面板的状态判定。
 *
 * 这一块的状态有八种、且互相能同时成立（后台在跑 + 手上有旧笔记 + 用户正在编辑
 * 完全可能同时为真），所以**判定顺序本身就是产品决策**。老详情页把判断散在六处，
 * 出现过「后台任务在跑，界面却显示空状态并邀请你再生成一次」这种自相矛盾的画面。
 *
 * 这里用的是**真实**的判定模块（notes/notesState.ts）：纯函数、无 React、无 DOM，
 * node --test 可以直接加载。
 *
 * 跑法：node --test frontend/tests/*.test.ts（Node 24 原生剥类型，无需构建）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  advanceSummaryProgress,
  deriveNotesView,
  isJobActive,
  jobPercent,
  jobStageLabel,
  splitNoteHeading,
  templateLabel,
  NOTE_TEMPLATES,
  type NotesTaskFacts,
} from "../src/notes/notesState.ts";
import type { SummaryJob } from "../src/api/detail.ts";

const IDLE = { generating: false, editing: false };

function task(patch: Partial<NotesTaskFacts> = {}): NotesTaskFacts {
  return { status: "success", summary_md: "", summary_mode: "none", ...patch };
}

function job(patch: Partial<SummaryJob> = {}): SummaryJob {
  return {
    id: "job-1",
    task_id: "t1",
    template: "general",
    content_revision: 3,
    status: "running",
    stage: "分析第 2/5 段转录",
    progress: 40,
    completed_steps: 2,
    total_steps: 5,
    error: null,
    created_at: null,
    started_at: null,
    updated_at: null,
    finished_at: null,
    ...patch,
  };
}

/* ── 基本映射 ─────────────────────────────────────────────────────────── */

test("没有笔记 = 空状态；有笔记按 summary_mode 分成本地提纲与正式笔记", () => {
  assert.equal(deriveNotesView(task(), null, IDLE), "empty");
  assert.equal(
    deriveNotesView(task({ summary_md: "# 标题\n正文", summary_mode: "ai_or_edited" }), null, IDLE),
    "ready",
  );
  assert.equal(
    deriveNotesView(
      task({ summary_md: "# 标题\n正文", summary_mode: "local_fallback" }),
      null,
      IDLE,
    ),
    "local_fallback",
  );
});

test("只有空白字符的笔记算没有笔记", () => {
  assert.equal(
    deriveNotesView(task({ summary_md: "  \n\n ", summary_mode: "ai_or_edited" }), null, IDLE),
    "empty",
  );
});

test("任务没成功时整块不可用，哪怕库里还留着上一版笔记", () => {
  for (const status of ["pending", "processing", "failed"]) {
    assert.equal(
      deriveNotesView(task({ status, summary_md: "# 旧笔记" }), null, IDLE),
      "disabled",
      `${status} 必须是 disabled`,
    );
  }
  assert.equal(deriveNotesView(undefined, null, IDLE), "disabled");
  assert.equal(deriveNotesView(null, null, IDLE), "disabled");
});

/* ── 判定顺序：这里每一条都是一次产品决策 ───────────────────────────── */

test("编辑中优先于后台任务：不许把用户没保存的文字换掉", () => {
  const view = deriveNotesView(
    task({ summary_md: "# 笔记", summary_mode: "ai_or_edited" }),
    job({ status: "running" }),
    { generating: false, editing: true },
  );
  assert.equal(view, "editing");
});

test("编辑中仍然让位于 disabled：任务都没成功，编辑器不该存在", () => {
  const view = deriveNotesView(task({ status: "failed", summary_md: "# 笔记" }), null, {
    generating: false,
    editing: true,
  });
  assert.equal(view, "disabled");
});

test("手上没有笔记时不进编辑态（编辑器要有东西可编辑）", () => {
  const view = deriveNotesView(task(), null, { generating: false, editing: true });
  assert.equal(view, "empty");
});

test("后台任务优先于本地 pending：202 之后本地 pending 会先落回 false", () => {
  for (const status of ["queued", "running"] as const) {
    assert.equal(
      deriveNotesView(task(), job({ status }), { generating: true, editing: false }),
      "generating_background",
      `${status} 必须显示后台进度卡`,
    );
  }
});

test("同步生成中：没有后台任务时才显示同步态", () => {
  assert.equal(
    deriveNotesView(task(), null, { generating: true, editing: false }),
    "requesting",
  );
  // 已经落定的后台任务不该把同步生成挡住（用户正在发起新的一次）。
  assert.equal(
    deriveNotesView(task(), job({ status: "failed" }), { generating: true, editing: false }),
    "requesting",
  );
});

test("后台任务失败：手上没笔记才独占整块，有旧笔记时让旧笔记继续可读", () => {
  const failed = job({ status: "failed", error: "上游超时" });
  assert.equal(deriveNotesView(task(), failed, IDLE), "job_failed");
  assert.equal(
    deriveNotesView(task({ summary_md: "# 旧笔记", summary_mode: "ai_or_edited" }), failed, IDLE),
    "ready",
    "有旧笔记时不该拿一张失败卡片把它盖住",
  );
});

test("后台任务成功后不再是「生成中」，由任务本身的笔记决定显示什么", () => {
  const done = job({ status: "success", progress: 96 });
  assert.equal(deriveNotesView(task(), done, IDLE), "empty");
  assert.equal(
    deriveNotesView(task({ summary_md: "# 笔记", summary_mode: "ai_or_edited" }), done, IDLE),
    "ready",
  );
});

/* ── 判定函数是纯的：不许就地改参数 ─────────────────────────────────── */

test("deriveNotesView 不修改传进来的对象", () => {
  const item = task({ summary_md: "# 笔记", summary_mode: "ai_or_edited" });
  const running = job({ status: "running" });
  const pending = { generating: true, editing: true };
  const itemBefore = JSON.stringify(item);
  const jobBefore = JSON.stringify(running);
  const pendingBefore = JSON.stringify(pending);

  deriveNotesView(item, running, pending);

  assert.equal(JSON.stringify(item), itemBefore, "任务对象被改动了");
  assert.equal(JSON.stringify(running), jobBefore, "job 对象被改动了");
  assert.equal(JSON.stringify(pending), pendingBefore, "pending 对象被改动了");
});

test("同一组输入连续调用结果相同（没有藏起来的内部状态）", () => {
  const item = task({ summary_md: "# 笔记", summary_mode: "local_fallback" });
  const first = deriveNotesView(item, null, IDLE);
  const second = deriveNotesView(item, null, IDLE);
  assert.equal(first, second);
  assert.equal(first, "local_fallback");
});

/* ── 进度 ─────────────────────────────────────────────────────────────── */

test("isJobActive 只认 queued / running", () => {
  assert.equal(isJobActive(job({ status: "queued" })), true);
  assert.equal(isJobActive(job({ status: "running" })), true);
  assert.equal(isJobActive(job({ status: "success" })), false);
  assert.equal(isJobActive(job({ status: "failed" })), false);
  assert.equal(isJobActive(null), false);
  assert.equal(isJobActive(undefined), false);
});

test("进度夹到 0–100，成功时补到 100（服务端跑完前压在 ≤96）", () => {
  assert.equal(jobPercent(job({ progress: 40 })), 40);
  assert.equal(jobPercent(job({ progress: 96 })), 96);
  assert.equal(jobPercent(job({ status: "success", progress: 96 })), 100);
  assert.equal(jobPercent(job({ progress: -5 })), 0);
  assert.equal(jobPercent(job({ progress: 250 })), 100);
  assert.equal(jobPercent(job({ progress: Number.NaN })), 0);
  assert.equal(jobPercent(null), 0);
});

test("阶段文案：服务端给了就用它，没给按状态兜底，绝不留空", () => {
  assert.equal(jobStageLabel(job({ stage: "综合全片并检查质量" })), "综合全片并检查质量");
  assert.equal(jobStageLabel(job({ stage: "   " })), "正在生成");
  assert.equal(jobStageLabel(job({ stage: null, status: "queued" })), "排队中，等待空闲的生成位");
  assert.notEqual(jobStageLabel(null), "");
});

/* ── 模板 ─────────────────────────────────────────────────────────────── */

test("三个模板的值与服务端 SUMMARY_TEMPLATES 的键逐字一致", () => {
  assert.deepEqual(
    NOTE_TEMPLATES.map((item) => item.value),
    ["general", "meeting", "study"],
  );
  assert.equal(templateLabel("meeting"), "会议纪要");
  assert.equal(templateLabel("study"), "学习笔记");
  // 认不出来的值退回通用，不要在按钮上显示一个空字符串。
  assert.equal(templateLabel("nope"), "通用");
});

/* ── 标题拆分 ─────────────────────────────────────────────────────────── */

test("笔记的第一个标题被提出来当面板标题，正文里不再重复", () => {
  const { heading, body } = splitNoteHeading("# 索引选择性与执行计划\n\n## 概览\n正文一句。");
  assert.equal(heading, "索引选择性与执行计划");
  assert.ok(!body.includes("索引选择性与执行计划"), "标题必须从正文里去掉，否则同屏出现两次");
  assert.ok(body.includes("## 概览"), "正文里其余内容要原样保留");
});

test("## 也算笔记标题，### 不算", () => {
  assert.equal(splitNoteHeading("## 会议纪要\n正文").heading, "会议纪要");
  assert.equal(splitNoteHeading("### 太深了\n正文").heading, null);
});

test("直接从正文开写时不硬凑标题，正文一个字都不动", () => {
  const source = "他主张两件事。\n\n## 概览\n略。";
  const { heading, body } = splitNoteHeading(source);
  assert.equal(heading, null);
  assert.equal(body, source);
});

test("标题前的空行不影响判定", () => {
  const { heading, body } = splitNoteHeading("\n\n# 标题\n正文");
  assert.equal(heading, "标题");
  assert.equal(body.trim(), "正文");
});


test("同一job的进度与步数不倒退，新job不继承旧百分比", () => {
  const before = job({ id: "a", progress: 65, completed_steps: 3, total_steps: 5, stage: "第3步" });
  const behind = job({ id: "a", progress: 2, completed_steps: 1, total_steps: 5, stage: "第1步" });
  const next = advanceSummaryProgress(before, behind)!;
  assert.deepEqual([next.progress, next.completed_steps, next.stage], [65, 3, "第3步"]);
  assert.equal(advanceSummaryProgress(before, job({ id: "b", progress: 2 }))!.progress, 2);
  assert.equal(advanceSummaryProgress(before, job({ id: "a", status: "success", progress: 96 }))!.progress, 100);
});
