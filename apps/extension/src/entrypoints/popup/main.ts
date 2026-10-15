import { browser } from "wxt/browser";
import { platformNames } from "../../capture/pages";
import { CONNECT_PATH } from "../../config";
import { statusLine, unsupportedHint } from "../../lib/labels";
import type { TabState } from "../../lib/messages";
import { ask } from "../../lib/runtime";

// The toolbar popup, shown where the toolbar button cannot open the in-page panel: pages that are
// not a single video, and a video page whose panel could not be reached.

const app = document.getElementById("app") as HTMLElement;
const serverLabel = document.getElementById("server") as HTMLElement;
const update = document.getElementById("update") as HTMLElement;

document.getElementById("settings")?.addEventListener("click", () => {
  void browser.runtime.openOptionsPage();
  window.close();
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

function notConnected(state: TabState): void {
  const connect = el("button", "去连接", "primary");
  connect.addEventListener("click", () => openTab(`${state.serverOrigin}${CONNECT_PATH}`));
  const manual = el("button", "手动填写", "quiet");
  manual.addEventListener("click", () => {
    void browser.runtime.openOptionsPage();
    window.close();
  });
  const row = el("div", undefined, "row");
  row.append(connect, manual);
  app.replaceChildren(
    el("h1", "还没连接 Verbatim"),
    el("p", "在 Verbatim 网站上点「连接扩展」，扩展会自动拿到令牌。", "muted"),
    row,
  );
}

function notVideoPage(state: TabState): void {
  const library = el("button", "打开视频库", "primary");
  library.addEventListener("click", () => openTab(`${state.serverOrigin}/`));
  const row = el("div", undefined, "row");
  row.append(library);
  // A page that is playing a video of a kind the extension cannot take is not told to go and
  // open a video page.
  const site = state.unsupported;
  app.replaceChildren(
    el("h1", site ? "这种页面还不支持" : "打开一个视频页面，再点这里"),
    el(
      "p",
      site
        ? unsupportedHint(site)
        : "支持 B 站、YouTube、抖音和小鹅通的单个视频页面，以及学丞的课程页面。",
      "muted",
    ),
    row,
  );
}

/** A video page whose panel the toolbar button could not open by itself. */
function videoPage(state: TabState, tabId: number): void {
  if (!state.page) return;
  const open = el("button", "在页面上打开 Verbatim", "primary");
  const problem = el("p", "", "error");
  open.addEventListener("click", async () => {
    open.disabled = true;
    problem.textContent = "";
    const result = await ask({ type: "open_panel", tabId });
    if (result.ok) {
      window.close();
      return;
    }
    problem.textContent = result.message;
    open.disabled = false;
  });
  const row = el("div", undefined, "row");
  row.append(open);
  const nodes: Node[] = [el("h1", `${platformNames[state.page.platform]}视频`)];
  if (state.video) {
    const title = el("p", state.video.title, "title");
    title.title = state.video.title;
    nodes.push(title, el("p", statusLine(state.video).text, "muted"));
  } else if (state.problem) {
    nodes.push(el("p", state.problem, "error"));
  } else {
    nodes.push(el("p", "还不在 Verbatim 里，可以在页面上交给 Verbatim。", "muted"));
  }
  app.replaceChildren(...nodes, row, problem);
}

/** One line above everything else; the install page on the site walks through updating. */
function newVersion(state: TabState, version: string): void {
  const go = el("button", "去更新", "link");
  go.addEventListener("click", () => openTab(`${state.serverOrigin}${CONNECT_PATH}`));
  update.replaceChildren(
    el("span", `有新版本 ${version}（当前 ${browser.runtime.getManifest().version}）`),
    go,
  );
  update.hidden = false;
}

async function start(): Promise<void> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) {
    app.replaceChildren(el("p", "读不到当前标签页。", "error"));
    return;
  }
  const state = await ask({ type: "tab_state", tabId: tab.id });
  serverLabel.textContent = state.serverOrigin.replace(/^https?:\/\//, "");
  serverLabel.title = state.serverOrigin;
  if (state.newVersion) newVersion(state, state.newVersion);
  if (!state.paired) notConnected(state);
  else if (!state.page) notVideoPage(state);
  else videoPage(state, tab.id);
}

start().catch(() => {
  app.replaceChildren(
    el("p", "扩展出错了：请在 chrome://extensions 重新加载扩展后再试。", "error"),
  );
});
