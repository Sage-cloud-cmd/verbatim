import type { JobError, Notes, NotesState, TranscriptState } from "@verbatim/contract";
import { formatTimestamp, isSettingsProblem, type Paragraph, speakerLabel } from "@verbatim/core";
import type { VideoPage } from "../capture/pages";
import {
  backupText,
  failureText,
  gapsText,
  HAND_OVER_AGAIN_HINT,
  importHint,
  type Problem,
  problemText,
  retryFailedText,
  SLOW_RETRYING,
  SO_FAR_HINT,
  SPEAKERS_PENDING,
  soFarLine,
  speakersMissingText,
  transcriptStatus,
} from "../lib/labels";
import { button, h } from "./dom";
import { renderMarkdown, type Seek, stampButton, tidyDraftTail } from "./markdown";
import type { Busy } from "./model";

// What the panel's body shows in each state, built fresh from plain inputs. The panel decides
// when to build again; these only build.

export type ViewActions = {
  connect: () => void;
  manual: () => void;
  retryLookup: () => void;
  /** Read the transcript and the notes again now. */
  retryReads: () => void;
  importPage: () => void;
  settings: () => void;
  retry: () => void;
  regenerate: () => void;
  confirmOverwrite: (go: boolean) => void;
  reload: () => void;
  seek: Seek;
};

function empty(lead: string | null, text: string | null, ...extra: (Node | null)[]): HTMLElement {
  return h(
    "div",
    { class: "empty" },
    lead === null ? null : h("p", { class: "lead", text: lead }),
    text === null ? null : h("p", { text }),
    ...extra,
  );
}

function row(...children: (Node | null | false)[]): HTMLElement {
  return h("div", { class: "row" }, ...children);
}

/** A tinted message line with its own buttons: progress (info), attention (warn) or failure (error). */
function note(
  tone: "info" | "warn" | "error",
  text: string,
  detail: string | null,
  ...actions: (Node | null)[]
): HTMLElement {
  const present = actions.filter((action): action is Node => action !== null);
  return h(
    "div",
    { class: "note", attrs: { "data-tone": tone, ...(tone === "error" ? { role: "alert" } : {}) } },
    h(
      "span",
      { class: "text" },
      text,
      detail ? h("span", { class: "detail", text: detail }) : null,
    ),
    present.length > 0 ? h("span", { class: "row" }, ...present) : null,
  );
}

export function loadingView(text = "正在读取…"): Node[] {
  return [empty(null, text)];
}

export function staleView(actions: ViewActions): Node[] {
  return [
    empty(
      "扩展刚更新过",
      "扩展刚更新过，刷新这个页面后继续使用。",
      button("刷新页面", actions.reload, { class: "btn primary" }),
    ),
  ];
}

export function connectView(actions: ViewActions): Node[] {
  return [
    empty(
      "还没连接 Verbatim",
      "在 Verbatim 网站上点「连接扩展」，扩展会自动拿到令牌。",
      row(
        button("去连接", actions.connect, { class: "btn primary" }),
        button("手动填写", actions.manual, { class: "btn quiet" }),
      ),
    ),
  ];
}

export function problemView(message: string, unauthorized: boolean, actions: ViewActions): Node[] {
  return [
    empty(
      null,
      null,
      h("p", { class: "error-text", text: message }),
      row(
        // The message says where this goes: the website's page that connects the extension.
        unauthorized
          ? button("重新连接", actions.connect, {
              class: "btn primary",
              title: "打开 Verbatim 网站的扩展连接页",
            })
          : null,
        button("重试", actions.retryLookup, { class: unauthorized ? "btn" : "btn primary" }),
      ),
    ),
  ];
}

/** A lookup that ran into its deadline: it is being made again, and can be made again now. */
export function slowView(actions: ViewActions): Node[] {
  return [empty(null, `${SLOW_RETRYING}…`, button("重试", actions.retryLookup, { class: "btn" }))];
}

/**
 * `stage`: what is going on while the page is being handed over (`importStageText`), null when it
 * is not.
 */
export function importView(
  page: VideoPage,
  stage: string | null,
  error: string | null,
  actions: ViewActions,
): Node[] {
  const importing = stage !== null;
  const label = importing ? "正在交给 Verbatim…" : error ? "再试一次" : "交给 Verbatim";
  return [
    empty(
      "这个视频还不在 Verbatim 里",
      importHint(page.platform),
      button(label, actions.importPage, { class: "btn primary", disabled: importing }),
      stage === null ? null : h("p", { class: "sub", attrs: { role: "status" }, text: stage }),
      error ? h("p", { class: "error-text", text: error }) : null,
    ),
  ];
}

/** A read that failed: why, or that it is being tried again, and a way to try it now. */
function readProblem(problem: Problem, actions: ViewActions): HTMLElement {
  const slow = problem.transient === "slow";
  return row(
    h("p", {
      class: slow ? "sub" : "error-text",
      text: slow ? `${SLOW_RETRYING}…` : problemText(problem),
    }),
    button("重试", actions.retryReads, { class: "btn quiet" }),
  );
}

/**
 * Stage and bar while the transcript is queued, fetched or transcribed; nothing otherwise. The bar
 * fills as far as the server says (the audio fetched so far, then the transcribing), and sweeps
 * while that is not known.
 */
export function progressBlock(state: TranscriptState): Node[] {
  if (state.state !== "queued" && state.state !== "fetching" && state.state !== "transcribing") {
    return [];
  }
  const fill = h("i");
  const bar = h("div", { class: "bar", attrs: { "aria-hidden": "true" } }, fill);
  const percent =
    state.state === "transcribing"
      ? state.progress
      : state.state === "fetching"
        ? (state.progress ?? null)
        : null;
  if (percent !== null) fill.style.width = `${percent}%`;
  else bar.dataset.indeterminate = "";
  return [
    h("div", { class: "stage", attrs: { role: "status" }, text: transcriptStatus(state) }),
    bar,
  ];
}

/** The failure's own buttons: settings first when the fix is there, then try again. */
function failureActions(
  error: JobError,
  retryLabel: string,
  run: () => void,
  running: boolean,
  actions: ViewActions,
): (Node | null)[] {
  if (isSettingsProblem(error.code)) {
    return [
      button("去设置", actions.settings, { class: "btn primary" }),
      button("重试", run, { disabled: running }),
    ];
  }
  return [button(retryLabel, run, { disabled: running })];
}

export type NotesInput = {
  state: NotesState;
  /** Markdown written so far while generating. */
  draft: string | null;
  /** The notes as last read: the current version, or the previous one while new ones are made. */
  notes: Notes | null;
  /** Reading the notes failed. */
  problem: Problem | null;
  busy: Busy;
  error: string | null;
  /** Asking before regenerating over the person's own edits. */
  confirming: boolean;
};

export function notesView(input: NotesInput, actions: ViewActions): Node[] {
  const { state, notes } = input;
  const running = input.busy === "regenerate_notes";
  const nodes: Node[] = [];
  const markdown = (source: string) => {
    const root = h("div", { class: "markdown" });
    renderMarkdown(root, source, actions.seek);
    return root;
  };
  const errorLine = input.error ? h("p", { class: "error-text", text: input.error }) : null;

  if (input.confirming) {
    nodes.push(
      note(
        "warn",
        "你改过这份笔记。重新生成会用 AI 的新版本覆盖你的修改。",
        null,
        button("覆盖并重新生成", () => actions.confirmOverwrite(true), { class: "btn primary" }),
        button("取消", () => actions.confirmOverwrite(false)),
      ),
    );
  }

  switch (state.state) {
    case "waiting":
      return [empty(null, "原文好了以后会自动生成笔记。")];
    case "unconfigured":
      return [
        empty(
          null,
          "还没有配置写笔记的模型，所以没有生成笔记。",
          button("去设置", actions.settings, { class: "btn primary" }),
        ),
      ];
    case "none":
      return [
        empty(
          null,
          "这个视频还没有笔记。",
          button("生成笔记", actions.regenerate, { class: "btn primary", disabled: running }),
          errorLine,
        ),
      ];
    case "queued":
      if (!notes) return [empty(null, "笔记排队中…")];
      nodes.push(
        note("info", "正在重新生成（排队中），好了会替换下面的笔记。", null),
        markdown(notes.markdown),
      );
      return nodes;
    case "generating": {
      const fill = h("i");
      fill.style.width = `${state.progress}%`;
      nodes.push(
        h(
          "div",
          { class: "progress-line" },
          h("div", { class: "stage", text: `笔记生成中 ${state.progress}%` }),
          h("div", { class: "bar", attrs: { "aria-hidden": "true" } }, fill),
        ),
      );
      if (input.draft) {
        const root = markdown(tidyDraftTail(input.draft));
        root.setAttribute("aria-busy", "true");
        nodes.push(root);
      } else if (notes) {
        nodes.push(
          note("info", "正在重新生成，好了会替换下面的笔记。", null),
          markdown(notes.markdown),
        );
      } else {
        nodes.push(empty(null, "正在阅读原文…"));
      }
      return nodes;
    }
    case "ready":
      if (state.stale && !input.confirming) {
        nodes.push(
          note(
            "warn",
            "原文更新过，笔记可能过时了",
            null,
            button("重新生成", actions.regenerate, { disabled: running }),
          ),
        );
      }
      if (errorLine) nodes.push(errorLine);
      if (!notes) {
        nodes.push(
          input.problem ? readProblem(input.problem, actions) : empty(null, "正在读取笔记…"),
        );
        return nodes;
      }
      nodes.push(markdown(notes.markdown));
      nodes.push(
        h("p", {
          class: "meta",
          text: notes.edited ? "编辑过" : notes.model ? `AI 生成 · ${notes.model}` : "AI 生成",
        }),
      );
      return nodes;
    case "failed":
      if (!input.confirming) {
        nodes.push(
          note(
            "error",
            failureText("笔记生成", state.error),
            state.error.detail,
            ...failureActions(state.error, "重新生成", actions.regenerate, running, actions),
          ),
        );
      }
      if (errorLine) nodes.push(errorLine);
      if (notes) nodes.push(markdown(notes.markdown));
      return nodes;
  }
}

export type TranscriptInput = {
  state: TranscriptState;
  /** There is a transcript to read (perhaps the previous one, while transcribing again). */
  readable: boolean;
  /**
   * The server has audio to transcribe from again (`VideoDetail.transcribeAgain`); null until the
   * video's record has been read, when no button is offered that might have to be taken back.
   */
  transcribeAgain: boolean | null;
  /** Paragraphs read so far; null until the transcript has been read. */
  paragraphs: readonly Paragraph[] | null;
  /** The text recognised so far is shown below, in the transcript's place. */
  partial: boolean;
  problem: Problem | null;
  /** The text is complete, but who says what is still being worked out. */
  speakersPending: boolean;
  busy: Busy;
  /** What is going on while the page is handed over again (`importStageText`). */
  stage: string | null;
  error: string | null;
  /**
   * How the transcript on hand was made (`VideoDetail.transcriptInfo`, missing fields as none);
   * null until the video's record has been read.
   */
  info: {
    backupBecause: string | null;
    /** The backup made only some stretches; the primary the rest (`enginesShared`). */
    partialBackup: boolean;
    gaps: readonly { startMs: number; endMs: number }[];
    speakersMissing: string | null;
  } | null;
};

/** What sits above the paragraphs: progress, failure, or why there are none. */
export function transcriptTop(input: TranscriptInput, actions: ViewActions): Node[] {
  const { state } = input;
  const nodes: Node[] = [];
  const running =
    state.state === "queued" || state.state === "fetching" || state.state === "transcribing";
  if (running) {
    nodes.push(
      input.readable
        ? note("info", "正在重新转录，好了会替换下面的原文。", null)
        : input.partial
          ? h("p", { class: "sub", text: SO_FAR_HINT })
          : empty(null, "原文正在生成，好了会自动显示在这里。"),
    );
  }
  if (state.state === "ready" && state.retryFailed) {
    // The text below is the earlier transcript: say so, why the new one did not come, and try again.
    const failed = state.retryFailed;
    const again = input.transcribeAgain
      ? failureActions(failed, "再试一次", actions.retry, input.busy === "retry", actions)
      : [];
    nodes.push(note("warn", retryFailedText(failed), failed.detail, ...again));
  }
  if (state.state === "failed") {
    // No audio on the server to transcribe from again: the page itself can hand it over again.
    const retry =
      input.transcribeAgain === null
        ? []
        : input.transcribeAgain
          ? failureActions(state.error, "重新转录", actions.retry, input.busy === "retry", actions)
          : [
              button("重新交给 Verbatim", actions.importPage, {
                disabled: input.busy === "import",
              }),
            ];
    nodes.push(note("error", failureText("转录", state.error), state.error.detail, ...retry));
    if (input.stage !== null) {
      nodes.push(h("p", { class: "sub", attrs: { role: "status" }, text: input.stage }));
    } else if (input.transcribeAgain === false) {
      nodes.push(h("p", { class: "sub", text: HAND_OVER_AGAIN_HINT }));
    }
  }
  if (state.state === "ready" && input.info) {
    // How this transcript came about, where that matters to whoever reads it, as on the website.
    const { backupBecause, partialBackup, gaps, speakersMissing } = input.info;
    if (backupBecause) {
      const text = backupText(backupBecause, partialBackup);
      nodes.push(note("warn", text, null, button("去设置", actions.settings)));
    }
    const missing = gapsText(gaps);
    if (missing) nodes.push(note("warn", missing, null));
    if (speakersMissing) {
      nodes.push(h("p", { class: "sub", text: speakersMissingText(speakersMissing) }));
    }
  }
  if (input.error) nodes.push(h("p", { class: "error-text", text: input.error }));
  if (input.readable && input.paragraphs === null) {
    // The text so far stays readable while the transcript that replaces it is on its way.
    if (input.problem) nodes.push(readProblem(input.problem, actions));
    else if (!input.partial) nodes.push(empty(null, "正在读取原文…"));
  } else if (input.paragraphs?.length === 0 && state.state === "ready") {
    nodes.push(empty(null, "这个视频没有识别出文字。"));
  } else if (input.speakersPending && input.paragraphs !== null) {
    // So that the text re-flowing a little later, with names on it, is no surprise.
    nodes.push(h("p", { class: "sub", attrs: { role: "status" }, text: SPEAKERS_PENDING }));
  }
  return nodes;
}

/** Under the text recognised so far: how far it reaches, or that the transcript is coming. */
export function soFarFoot(
  soFar: { coveredMs: number; durationMs: number | null; transcriptRevision: number | null },
  finished: boolean,
): Node[] {
  return [
    h("p", {
      class: "sub so-far-line",
      attrs: { role: "status" },
      text: soFarLine(soFar, finished),
    }),
  ];
}

export function paragraphRows(paragraphs: readonly Paragraph[], seek: Seek): Node[] {
  return paragraphs.map((paragraph, index) =>
    h(
      "div",
      { class: "para", attrs: { "data-index": String(index) } },
      stampButton(formatTimestamp(paragraph.startMs), paragraph.startMs, seek),
      h(
        "p",
        {},
        paragraph.speaker === undefined
          ? null
          : h("span", {
              class: "speaker",
              text: speakerLabel(paragraph.speaker),
              attrs: { "data-speaker": String(paragraph.speaker % 2) },
            }),
        paragraph.text,
      ),
    ),
  );
}
