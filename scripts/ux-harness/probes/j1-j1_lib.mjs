// J1 审计公共工具：给 cdp.mjs 的 Chrome 实例补上「按 requestId 记录传输字节」
// 和「注入 CLS 观察器」两件事——cdp.mjs 本身只记 method/url/status。
import { setTimeout as delay } from "node:timers/promises";

export const BASE = "http://127.0.0.1:8834";
export const SHOTS = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j1";

/** 记录每个请求的 encodedDataLength（Network.loadingFinished）与 mimeType。 */
export function trackBytes(chrome) {
  const bytes = new Map(); // requestId -> {url, type, encoded}
  chrome.ws.addEventListener("message", (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.method === "Network.requestWillBeSent") {
      bytes.set(msg.params.requestId, {
        url: msg.params.request.url,
        type: msg.params.type || "",
        encoded: 0,
        wallStart: msg.params.wallTime,
        ts: msg.params.timestamp,
      });
    } else if (msg.method === "Network.responseReceived") {
      const hit = bytes.get(msg.params.requestId);
      if (hit) { hit.type = msg.params.type; hit.mime = msg.params.response.mimeType; hit.status = msg.params.response.status; }
    } else if (msg.method === "Network.loadingFinished") {
      const hit = bytes.get(msg.params.requestId);
      if (hit) { hit.encoded = msg.params.encodedDataLength; hit.tsEnd = msg.params.timestamp; }
    }
  });
  return {
    all: () => Array.from(bytes.values()),
    reset: () => bytes.clear(),
  };
}

/** 在每个新文档最开始注入：CLS 观察器 + 首个「任务行出现」的时间戳。 */
export const OBSERVER_SRC = `
(() => {
  window.__cls = 0;
  window.__shifts = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.hadRecentInput) {
          window.__cls += e.value;
          window.__shifts.push({ v: +e.value.toFixed(5), t: +e.startTime.toFixed(1) });
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch (e) {}
  window.__marks = {};
  const mark = (k) => { if (window.__marks[k] === undefined) window.__marks[k] = performance.now(); };
  window.__mark = mark;
  const scan = () => {
    try {
      if (document.querySelector("[data-testid=task-row]")) mark("firstRow");
      if (document.querySelector("[aria-busy='true']")) mark("skeleton");
      const root = document.getElementById("root");
      if (root && root.childElementCount) mark("reactMounted");
      if (document.querySelector("[class*=composer]")) mark("composer");
      if (document.querySelector("[class*=empty]")) mark("emptyState");
      if (document.querySelector("[class*=segmented]")) mark("filters");
    } catch (e) {}
  };
  const start = () => {
    try {
      const mo = new MutationObserver(scan);
      mo.observe(document, { childList: true, subtree: true });
      window.__mo = mo;
      scan();
    } catch (e) { window.__moErr = String(e); }
  };
  if (document.documentElement) start();
  else document.addEventListener("readystatechange", start, { once: true });
})();
`;

export async function injectObservers(chrome) {
  await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: OBSERVER_SRC });
}

/** 等到表达式为真，返回等待毫秒数。 */
export async function waitTrue(chrome, expr, { timeoutMs = 10000, intervalMs = 16, label = expr } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    let ok = false;
    try { ok = await chrome.js(expr); } catch { /* 导航中 */ }
    if (ok) return Date.now() - t0;
    await delay(intervalMs);
  }
  throw new Error(`等待超时 ${label}`);
}

/** 页面内高精度轮询：在页面里 setInterval 检查条件，记录 performance.now()。
 *  比 CDP round-trip 精确得多（round-trip 本身 5-15ms）。 */
export async function armInPageWatch(chrome, name, conditionExpr) {
  await chrome.js(`
    (() => {
      window.__watch = window.__watch || {};
      window.__watch[${JSON.stringify(name)}] = { t0: performance.now(), hit: null };
      const w = window.__watch[${JSON.stringify(name)}];
      const check = () => {
        if (w.hit !== null) return;
        let ok = false;
        try { ok = (${conditionExpr}); } catch (e) {}
        if (ok) { w.hit = performance.now(); return; }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
      return true;
    })()
  `);
}

export async function readWatch(chrome, name) {
  return chrome.js(`(() => { const w = (window.__watch||{})[${JSON.stringify(name)}]; return w ? { t0: w.t0, hit: w.hit, ms: w.hit === null ? null : +(w.hit - w.t0).toFixed(1) } : null; })()`);
}

export { delay };
