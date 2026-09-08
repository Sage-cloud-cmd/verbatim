// J1-4 续：超时长文件是否在入口被拒；容量满时上传的反馈；重复提交后的定位。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, injectObservers, delay } from "./j1_lib.mjs";

const FIX = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/harness-j1/fixtures";
const TOASTS = `Array.from(document.querySelectorAll('[role=region][aria-label=通知] > *')).map(el => el.innerText.replace(/\\n+/g,' / ').trim())`;

async function setFile(chrome, selector, paths) {
  const { result } = await chrome.send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(selector)})` });
  await chrome.send("DOM.setFileInputFiles", { files: paths, objectId: result.objectId });
}
// 持续采样 toast，避免 4.2s 过期后读不到
async function watchToasts(chrome) {
  await chrome.js(`
    (() => {
      window.__toastLog = [];
      const seen = new Set();
      const t0 = performance.now();
      (function tick(){
        for (const el of document.querySelectorAll('[role=region][aria-label=通知] > *')) {
          const t = el.innerText.replace(/\\n+/g,' / ').trim();
          if (!seen.has(t)) { seen.add(t); window.__toastLog.push([+(performance.now()-t0).toFixed(0), t]); }
        }
        requestAnimationFrame(tick);
      })();
      return true;
    })()
  `);
}

const chrome = await Chrome.launch({ name: "j1-upload2", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await chrome.send("DOM.enable");
  await injectObservers(chrome);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(600);
  const cleaned = await chrome.js(`
    (async () => {
      const list = await (await fetch("/api/tasks?view=list", {credentials:"include"})).json();
      const kill = list.filter(t => t.status === "pending");
      for (const t of kill) await fetch("/api/tasks/" + t.id, { method: "DELETE", credentials: "include" });
      return kill.length;
    })()
  `);
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(600);
  console.log("清理 pending:", cleaned, "容量:", await chrome.js(`(document.querySelector("[class*=capacity]")||{}).textContent`));

  // ── 超 60 分钟文件 ──────────────────────────────────────────
  await watchToasts(chrome);
  const t0 = Date.now();
  await setFile(chrome, 'input[type=file]', [`${FIX}/probe-toolong.mp3`]);
  for (const wait of [1000, 2000, 4000, 8000]) {
    await delay(wait - (Date.now() - t0) > 0 ? wait - (Date.now() - t0) : 0);
    const s = await chrome.js(`({t:${Date.now()-t0}, toasts: window.__toastLog, rows: document.querySelectorAll("[data-testid=task-row]").length, bar: (document.querySelector('[role=progressbar][aria-label="上传进度"]')||{}).getAttribute ? document.querySelector('[role=progressbar][aria-label="上传进度"]').getAttribute("aria-valuenow") : null})`);
    console.log(" +" + wait + "ms:", JSON.stringify(s));
  }
  const rowsAfter = await chrome.js(`
    (async () => {
      const l = await (await fetch("/api/tasks?view=list",{credentials:"include"})).json();
      return l.slice(0,3).map(t => ({title: t.title, status: t.status, duration: t.duration, error: t.error}));
    })()
  `);
  console.log("服务端前三条:", JSON.stringify(rowsAfter));
  await chrome.shot(`${SHOTS}/13-upload-66min.png`);

  console.log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
