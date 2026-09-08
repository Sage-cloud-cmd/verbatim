// J1-5：等待态。轮询节奏 / tab 隐藏 / 焦点与 hover 是否被轮询打断 / 进度补间是否连续。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, injectObservers, delay } from "./j1_lib.mjs";

const chrome = await Chrome.launch({ name: "j1-poll", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await injectObservers(chrome);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(1000);

  // ── A. 轮询节奏（页面可见时）────────────────────────────────
  await chrome.js(`
    (() => {
      window.__net = [];
      const of = window.fetch;
      window.fetch = function (...a) {
        const u = String(a[0]);
        if (u.includes("/api/")) window.__net.push([+(performance.now()).toFixed(0), u.replace(location.origin,"")]);
        return of.apply(this, a);
      };
      return true;
    })()
  `);
  await delay(12000);
  const netA = await chrome.js(`window.__net`);
  const tasksTs = netA.filter(([, u]) => u.startsWith("/api/tasks?")).map(([t]) => t);
  const gaps = tasksTs.slice(1).map((t, i) => t - tasksTs[i]);
  console.log("A. 12s 内 /api/ 请求:", JSON.stringify(netA));
  console.log("   /api/tasks 间隔(ms):", JSON.stringify(gaps));
  const byUrl = {};
  for (const [, u] of netA) { const k = u.split("?")[0]; byUrl[k] = (byUrl[k]||0)+1; }
  console.log("   12s 内按端点计数:", JSON.stringify(byUrl));

  // ── B. tab 隐藏时是否停 ─────────────────────────────────────
  await chrome.js(`window.__net = [];`);
  await chrome.js(`
    (() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("blur"));
      return document.visibilityState;
    })()
  `);
  await delay(9000);
  const netB = await chrome.js(`window.__net`);
  console.log("\nB. 模拟 tab 隐藏 9s 内的请求:", JSON.stringify(netB));
  // 恢复
  await chrome.js(`
    (() => {
      delete document.visibilityState; delete document.hidden;
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      window.__net = [];
      window.__visT = performance.now();
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      return true;
    })()
  `);
  await delay(1500);
  const netC = await chrome.js(`window.__net.map(([t,u]) => [+(t - window.__visT).toFixed(0), u])`);
  console.log("   切回可见后 1.5s 内:", JSON.stringify(netC));

  // ── C. 轮询时焦点 / hover / 滚动是否被打断 ───────────────────
  await chrome.js(`
    (() => {
      const row = document.querySelectorAll("[data-testid=task-row]")[1];
      const btn = row.querySelector("a[class*=rowButton], button[class*=rowButton]");
      btn.focus();
      window.__focusLog = [];
      window.__focusStart = performance.now();
      window.__focusTarget = btn;
      (function tick(){
        const a = document.activeElement;
        window.__focusLog.push([+(performance.now()-window.__focusStart).toFixed(0), a === window.__focusTarget ? "kept" : (a.tagName + "/" + (a.textContent||"").trim().slice(0,12))]);
        setTimeout(tick, 250);
      })();
      // 记录第 2 行的位置，看轮询有没有让行跳动
      window.__geo = [];
      (function g(){
        const r = document.querySelectorAll("[data-testid=task-row]")[1];
        if (r) { const b = r.getBoundingClientRect(); window.__geo.push([+(performance.now()-window.__focusStart).toFixed(0), +b.top.toFixed(1), +b.height.toFixed(1)]); }
        setTimeout(g, 250);
      })();
      return true;
    })()
  `);
  await delay(7000);
  const focusLog = await chrome.js(`window.__focusLog`);
  const geo = await chrome.js(`window.__geo`);
  const lost = focusLog.filter(([, s]) => s !== "kept");
  console.log("\nC. 7s（>3 次轮询）内焦点:", lost.length === 0 ? "全程保持在行按钮上 ✓" : JSON.stringify(lost));
  const tops = new Set(geo.map(g => g[1])); const hs = new Set(geo.map(g => g[2]));
  console.log("   第 2 行 top 取值集合:", JSON.stringify([...tops]), "高度集合:", JSON.stringify([...hs]));

  // ── D. 进度补间：伪造递增的 progress，看进度条是连续走还是每 2s 跳 ──
  await chrome.js(`
    (() => {
      const of = window.fetch;
      window.__p = 45;
      window.fetch = function (...a) {
        const u = String(a[0]);
        const r = of.apply(this, a);
        if (!u.startsWith("/api/tasks?")) return r;
        return r.then(async (res) => {
          const data = await res.clone().json();
          window.__p = Math.min(99, window.__p + 7);
          for (const t of data) if (t.status === "processing") { t.progress = window.__p; t.stage = "语音识别中"; }
          return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
        });
      };
      return true;
    })()
  `);
  await delay(2500);
  await chrome.js(`
    (() => {
      window.__w = [];
      const bar = document.querySelector('[data-testid=progress-bar]');
      window.__bar = bar;
      const t0 = performance.now();
      (function s(){
        if (window.__bar) {
          const track = window.__bar.parentElement;
          window.__w.push([+(performance.now()-t0).toFixed(0), +(window.__bar.getBoundingClientRect().width / track.getBoundingClientRect().width * 100).toFixed(2), (window.__bar.closest("[class*=taskBody]").querySelector("[class*=progressText] b")||{}).textContent]);
        }
        setTimeout(s, 100);
      })();
      return !!bar;
    })()
  `);
  await delay(7000);
  const w = await chrome.js(`window.__w`);
  console.log("\nD. 进度条宽度采样 (t, 宽度%, 文本):");
  console.log("   ", JSON.stringify(w));
  const cssDur = await chrome.js(`(() => { const b = document.querySelector('[data-testid=progress-bar]'); const cs = getComputedStyle(b); return { transition: cs.transition, tween: getComputedStyle(b.closest("[data-testid=task-row]")).getPropertyValue("--wb-tween") }; })()`);
  console.log("   进度条 CSS:", JSON.stringify(cssDur));
  await chrome.shot(`${SHOTS}/14-progress.png`);

  console.log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
