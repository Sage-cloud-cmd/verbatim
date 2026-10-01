import type { VideoSummary } from "@verbatim/contract";
import { browser } from "wxt/browser";
import { platformNames } from "../../capture/pages";
import { notesStatus, transcriptStatus } from "../../lib/labels";
import type { TabState } from "../../lib/messages";
import { ask } from "../../lib/runtime";

const app = document.getElementById("app") as HTMLElement;
const serverLabel = document.getElementById("server") as HTMLElement;

document.getElementById("settings")?.addEventListener("click", () => {
  void browser.runtime.openOptionsPage();
});

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function openTab(url: string): void {
  void browser.tabs.create({ url });
  window.close();
}

function showVideo(state: TabState, tabId: number, video: VideoSummary, note?: string): void {
  const detail = el("button", "打开详情页", "primary");
  detail.addEventListener("click", () =>
    openTab(`${state.serverOrigin}/videos/${encodeURIComponent(video.id)}`),
  );
  const panel = el("button", "在页面旁打开面板");
  const problem = el("p", "", "error");
  panel.addEventListener("click", async () => {
    panel.disabled = true;
    const result = await ask({ type: "open_panel", tabId, videoId: video.id });
    if (result.ok) window.close();
    else {
      problem.textContent = result.message;
      panel.disabled = false;
    }
  });
  const row = el("div", undefined, "row");
  row.append(detail, panel);
  const title = el("p", video.title, "title");
  title.title = video.title;
  app.replaceChildren(
    ...(note ? [el("p", note, "muted")] : []),
    title,
    el("p", `${transcriptStatus(video.transcript)} · ${notesStatus(video.notes)}`, "muted"),
    row,
    problem,
  );
}

async function render(tabId: number): Promise<void> {
  const state = await ask({ type: "tab_state", tabId });
  serverLabel.textContent = state.serverOrigin.replace(/^https?:\/\//, "");
  serverLabel.title = state.serverOrigin;

  if (!state.paired) {
    const connect = el("button", "打开 Verbatim 连接扩展", "primary");
    connect.addEventListener("click", () => openTab(`${state.serverOrigin}/connect/extension`));
    const manual = el("button", "手动填写");
    manual.addEventListener("click", () => void browser.runtime.openOptionsPage());
    const row = el("div", undefined, "row");
    row.append(connect, manual);
    app.replaceChildren(
      el("h1", "还没连接 Verbatim"),
      el("p", "在 Verbatim 设置页点「连接扩展」，扩展会自动拿到令牌。", "muted"),
      row,
    );
    return;
  }

  if (!state.page) {
    app.replaceChildren(
      el("h1", "这个页面不能导入"),
      el("p", "打开 B 站、YouTube、抖音或小鹅通的单个视频页面，再点这里。", "muted"),
    );
    return;
  }

  const name = platformNames[state.page.platform];
  if (state.problem) {
    app.replaceChildren(el("h1", `${name}视频`), el("p", state.problem, "error"));
    return;
  }
  if (state.video) {
    showVideo(state, tabId, state.video, "这个视频已经在 Verbatim 里。");
    return;
  }

  const hint = {
    youtube: "会读取这个视频的字幕交给 Verbatim。",
    bilibili: "有字幕就直接用字幕，没有就由服务器转录音频。",
    douyin: "会把页面加载的音频交给 Verbatim 转录。",
    xiaoe: "会把页面加载的课程音频交给 Verbatim 转录。",
  }[state.page.platform];
  const submit = el("button", state.importing ? "正在交给 Verbatim…" : "交给 Verbatim", "primary");
  submit.disabled = state.importing;
  const problem = el("p", "", "error");
  submit.addEventListener("click", async () => {
    submit.disabled = true;
    submit.textContent = "正在交给 Verbatim…";
    problem.textContent = "";
    const result = await ask({ type: "import_tab", tabId });
    if (result.ok) {
      showVideo(
        state,
        tabId,
        result.value.video,
        result.value.reused ? "这个视频之前就导入过了。" : "已交给 Verbatim。",
      );
    } else {
      problem.textContent = result.message;
      submit.disabled = false;
      submit.textContent = "再试一次";
    }
  });
  const row = el("div", undefined, "row");
  row.append(submit);
  app.replaceChildren(el("h1", `${name}视频`), el("p", hint, "muted"), row, problem);
}

async function start(): Promise<void> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) {
    app.replaceChildren(el("p", "读不到当前标签页。", "error"));
    return;
  }
  await render(tab.id);
}

start().catch(() => {
  app.replaceChildren(
    el("p", "扩展出错了：请在 chrome://extensions 重新加载扩展后再试。", "error"),
  );
});
