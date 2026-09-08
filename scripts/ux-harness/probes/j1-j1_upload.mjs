// J1-4：上传文件（进度 / 取消 / 失败态），以及 J1-3 遗留的重复提交。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, injectObservers, delay } from "./j1_lib.mjs";

const FIX = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/harness-j1/fixtures";

const TOASTS = `Array.from(document.querySelectorAll('[role=region][aria-label=通知] > *')).map(el => ({
  text: el.innerText.replace(/\\n+/g, ' / ').trim(),
  actions: Array.from(el.querySelectorAll('button,a')).map(b => (b.getAttribute('aria-label')||b.textContent||'').trim()),
}))`;

async function setFile(chrome, selector, paths) {
  const { result } = await chrome.send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(selector)})` });
  await chrome.send("DOM.setFileInputFiles", { files: paths, objectId: result.objectId });
}

const chrome = await Chrome.launch({ name: "j1-upload", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await chrome.send("DOM.enable");
  await injectObservers(chrome);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(800);

  // ── 0. 清掉之前测试留下的 pending 任务，把容量放开 ────────────
  const cleaned = await chrome.js(`
    (async () => {
      const list = await (await fetch("/api/tasks?view=list", {credentials:"include"})).json();
      const kill = list.filter(t => t.source_type === "bilibili");
      for (const t of kill) await fetch("/api/tasks/" + t.id, { method: "DELETE", credentials: "include" });
      return { removed: kill.length };
    })()
  `);
  console.log("0. 清理:", JSON.stringify(cleaned));
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(800);
  console.log("   容量:", await chrome.js(`(document.querySelector("[class*=capacity]")||{}).textContent`));

  // ── 1. 重复提交（干净状态下重做）──────────────────────────────
  const U = "https://www.bilibili.com/video/BV1xx411c7mD";
  const btnCenter = async () => chrome.js(`(() => { const b = Array.from(document.querySelectorAll("button")).find(x=>x.textContent.includes("开始转录")); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2, disabled:b.disabled}; })()`);
  await chrome.type('input[aria-label="视频链接"]', U);
  await delay(200);
  let c = await btnCenter(); await chrome.clickAt(c.x, c.y);
  await delay(1500);
  const rows1 = await chrome.js(`document.querySelectorAll("[data-testid=task-row]").length`);
  console.log("1a. 第一次提交后 rows =", rows1, JSON.stringify(await chrome.js(TOASTS)));
  await delay(4500);
  await chrome.type('input[aria-label="视频链接"]', U);
  await delay(200);
  c = await btnCenter();
  console.log("1b. 第二次提交前按钮 disabled =", c.disabled);
  await chrome.clickAt(c.x, c.y);
  await delay(1800);
  console.log("1b. 重复提交:", JSON.stringify(await chrome.js(`({rows: document.querySelectorAll("[data-testid=task-row]").length, path: location.pathname, input: document.querySelector('input[aria-label="视频链接"]').value, toasts: ${TOASTS}})`), null, 1));
  await chrome.shot(`${SHOTS}/08-duplicate-clean.png`);
  await delay(4500);

  // 清掉，给上传腾容量
  await chrome.js(`(async () => { const l = await (await fetch("/api/tasks?view=list",{credentials:"include"})).json(); for (const t of l.filter(x=>x.source_type==="bilibili")) await fetch("/api/tasks/"+t.id,{method:"DELETE",credentials:"include"}); })()`);
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(600);

  // ── 2. 上传：小文件 ───────────────────────────────────────────
  await chrome.js(`
    (() => {
      window.__U = { start: null, bar: null, done: null, row: null, ratios: [] };
      const base = document.querySelectorAll("[data-testid=task-row]").length;
      window.__ubase = base;
      const tick = () => {
        const U = window.__U;
        if (U.start !== null) {
          const bar = document.querySelector('[role=progressbar][aria-label="上传进度"]');
          if (bar) { if (U.bar === null) U.bar = performance.now(); U.ratios.push([+(performance.now()-U.start).toFixed(0), +bar.getAttribute("aria-valuenow")]); }
          if (U.row === null && document.querySelectorAll("[data-testid=task-row]").length > base) U.row = performance.now();
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return true;
    })()
  `);
  await chrome.js(`window.__U.start = performance.now();`);
  await setFile(chrome, 'input[type=file]', [`${FIX}/probe-tone.mp3`]);
  await delay(2500);
  const U1 = await chrome.js(`(() => { const U=window.__U; const rel=k=>U[k]===null?null:+(U[k]-U.start).toFixed(0); return { firstBar: rel("bar"), rowAt: rel("row"), samples: U.ratios.length, ratios: U.ratios.slice(0,20), rows: document.querySelectorAll("[data-testid=task-row]").length, base: window.__ubase, toasts: ${TOASTS} }; })()`);
  console.log("\n2. 小文件上传 (96KB, 无节流):", JSON.stringify(U1, null, 1));
  await delay(4500);

  // ── 3. 上传：大文件 + 上行节流，看进度条与取消 ───────────────
  await chrome.send("Network.emulateNetworkConditions", { offline: false, downloadThroughput: (9*1024*1024)/8, uploadThroughput: (1.5*1024*1024)/8, latency: 120 });
  await chrome.js(`window.__U = { start: performance.now(), bar: null, row: null, ratios: [] };`);
  await setFile(chrome, 'input[type=file]', [`${FIX}/probe-big.mp3`]);
  await delay(1200);
  const mid = await chrome.js(`
    (() => {
      const bar = document.querySelector('[role=progressbar][aria-label="上传进度"]');
      const wrap = bar ? bar.closest("[class*=uploadBar]") || bar.parentElement : null;
      const cancelBtn = Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "取消上传");
      const input = document.querySelector('input[aria-label="视频链接"]');
      const main = Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("开始转录"));
      return {
        hasBar: !!bar, pct: bar ? bar.getAttribute("aria-valuenow") : null,
        barText: wrap ? wrap.innerText.replace(/\\n+/g,' / ') : null,
        cancel: !!cancelBtn, cancelRect: cancelBtn ? (r=>({top:+r.top.toFixed(0),w:+r.width.toFixed(0),h:+r.height.toFixed(0)}))(cancelBtn.getBoundingClientRect()) : null,
        inputDisabled: input.disabled, mainDisabled: main.disabled,
      };
    })()
  `);
  console.log("\n3. 大文件上传中 (1.2s 后):", JSON.stringify(mid));
  await chrome.shot(`${SHOTS}/09-upload-progress.png`);
  await delay(1500);
  const pct2 = await chrome.js(`(() => { const b = document.querySelector('[role=progressbar][aria-label="上传进度"]'); return b ? b.getAttribute("aria-valuenow") : null; })()`);
  console.log("   2.7s 时:", pct2);
  // 取消
  await chrome.js(`window.__cancelT = performance.now(); window.__cancelGone = null; (function t(){ if(window.__cancelGone===null && !document.querySelector('[role=progressbar][aria-label="上传进度"]')) window.__cancelGone = performance.now(); requestAnimationFrame(t); })();`);
  await chrome.clickText("取消上传");
  await delay(1200);
  console.log("   取消 → 进度条消失:", await chrome.js(`window.__cancelGone===null?null:+(window.__cancelGone-window.__cancelT).toFixed(0)`), "ms; toasts:", JSON.stringify(await chrome.js(TOASTS)));
  await chrome.shot(`${SHOTS}/10-upload-cancelled.png`);
  await chrome.send("Network.emulateNetworkConditions", { offline: false, downloadThroughput: -1, uploadThroughput: -1, latency: 0 });
  await delay(4500);

  // ── 4. 失败态：超时长文件 / 非媒体文件 ────────────────────────
  await chrome.js(`window.__U = { start: performance.now() };`);
  await setFile(chrome, 'input[type=file]', [`${FIX}/probe-bogus.mp4`]);
  await delay(3000);
  console.log("\n4a. 非媒体文件(.mp4 假文件):", JSON.stringify(await chrome.js(`({toasts: ${TOASTS}, rows: document.querySelectorAll("[data-testid=task-row]").length, input: document.querySelector('input[aria-label="视频链接"]').value})`), null, 1));
  await chrome.shot(`${SHOTS}/11-upload-bogus.png`);
  await delay(4500);

  await setFile(chrome, 'input[type=file]', [`${FIX}/probe-toolong.mp3`]);
  await delay(6000);
  console.log("4b. 超 60 分钟文件(66min/31MB):", JSON.stringify(await chrome.js(`({toasts: ${TOASTS}, rows: document.querySelectorAll("[data-testid=task-row]").length})`), null, 1));
  await chrome.shot(`${SHOTS}/12-upload-toolong.png`);

  console.log("console errors:", JSON.stringify(chrome.console_errors()));
} finally {
  await chrome.close();
}
