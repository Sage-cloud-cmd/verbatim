// J1 收尾：入场 stagger 的总时长、新行/重复行的可见性、worker 停摆时工作台说了什么。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, injectObservers, delay } from "./j1_lib.mjs";

const chrome = await Chrome.launch({ name: "j1-final", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__anim = [];
    document.addEventListener("animationstart", (e) => window.__anim.push(["start", e.animationName, +performance.now().toFixed(0)]), true);
    document.addEventListener("animationend", (e) => window.__anim.push(["end", e.animationName, +performance.now().toFixed(0)]), true);
  ` });
  await injectObservers(chrome);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(3000);

  // ── A. 入场 stagger 的总时长 ────────────────────────────────
  const A = await chrome.js(`
    (() => {
      const a = (window.__anim||[]).filter(x => x[1] === "card-drop");
      const starts = a.filter(x=>x[0]==="start").map(x=>x[2]);
      const ends = a.filter(x=>x[0]==="end").map(x=>x[2]);
      const cs = getComputedStyle(document.documentElement);
      return { rows: document.querySelectorAll("[data-testid=task-row]").length,
        firstStart: Math.min(...starts), lastEnd: Math.max(...ends),
        totalMs: Math.max(...ends) - Math.min(...starts),
        stagger: cs.getPropertyValue("--wb-stagger").trim(), durSlow: cs.getPropertyValue("--dur-slow").trim(),
        firstRowMark: (window.__marks||{}).firstRow };
    })()
  `);
  console.log("A. 首屏入场动画:", JSON.stringify(A));

  // ── B. worker 停摆时页面说了什么 ────────────────────────────
  const health = await chrome.js(`(async () => { const r = await fetch("/api/health"); const j = await r.json(); return { ok: j.ok, gates: j.gates, worker: j.worker }; })()`);
  console.log("\nB. /api/health:", JSON.stringify(health));
  const pendingRow = await chrome.js(`
    (() => {
      const r = Array.from(document.querySelectorAll("[data-testid=task-row]")).find(x => x.dataset.state === "pending");
      const p = Array.from(document.querySelectorAll("[data-testid=task-row]")).find(x => x.dataset.state === "processing");
      return { pending: r ? r.innerText.replace(/\\n+/g,' / ') : null, processing: p ? p.innerText.replace(/\\n+/g,' / ') : null,
        pageMentionsWorker: /worker|后台|未启动|停|异常/.test(document.body.innerText) };
    })()
  `);
  console.log("   排队行文案:", JSON.stringify(pendingRow, null, 1));
  const apiCalls = await chrome.js(`performance.getEntriesByType("resource").filter(r=>r.name.includes("/api/")).map(r=>r.name.replace(location.origin,"").split("?")[0]).filter((v,i,a)=>a.indexOf(v)===i)`);
  console.log("   工作台调用过的 API:", JSON.stringify(apiCalls));

  // ── C. 提交一条新任务后，新行在不在视口里 ────────────────────
  await chrome.js(`window.scrollTo(0, document.body.scrollHeight)`);
  await delay(500);
  const scrolled = await chrome.js(`Math.round(scrollY)`);
  await chrome.js(`document.querySelector('input[aria-label="视频链接"]')?.focus()`);
  const inputVisible = await chrome.js(`(() => { const i = document.querySelector('input[aria-label="视频链接"]'); const r = i.getBoundingClientRect(); return { top: +r.top.toFixed(0), inView: r.top >= 0 && r.bottom <= innerHeight, scrollY: Math.round(scrollY) }; })()`);
  console.log("\nC. 滚到底(" + scrolled + "px) 后 focus 输入框:", JSON.stringify(inputVisible));
  await chrome.send("Input.insertText", { text: "https://www.bilibili.com/video/BV1sx411T7QA" });
  await delay(200);
  await chrome.key("Enter");
  await delay(1800);
  const C = await chrome.js(`
    (() => {
      const rows = Array.from(document.querySelectorAll("[data-testid=task-row]"));
      const fresh = rows.find(r => r.dataset.fresh === "true") || rows[0];
      const r = fresh.getBoundingClientRect();
      return { scrollY: Math.round(scrollY), freshTop: +r.top.toFixed(0), inViewport: r.bottom > 0 && r.top < innerHeight,
        title: (fresh.querySelector("a")||{}).textContent, rows: rows.length };
    })()
  `);
  console.log("   提交后:", JSON.stringify(C));
  await chrome.shot(`${SHOTS}/21-submit-while-scrolled.png`);
  await delay(4500);

  // ── D. 重复提交时，原任务在不在视口里 ────────────────────────
  await chrome.js(`window.scrollTo(0, document.body.scrollHeight)`);
  await delay(400);
  await chrome.js(`document.querySelector('input[aria-label="视频链接"]')?.focus()`);
  await chrome.send("Input.insertText", { text: "https://www.bilibili.com/video/BV1sx411T7QA" });
  await delay(200);
  await chrome.key("Enter");
  await delay(1800);
  const D = await chrome.js(`
    (() => {
      const rows = Array.from(document.querySelectorAll("[data-testid=task-row]"));
      const fresh = rows.find(r => r.dataset.fresh === "true");
      const target = fresh || rows[0];
      const r = target.getBoundingClientRect();
      return { scrollY: Math.round(scrollY), hasFreshMark: !!fresh, top: +r.top.toFixed(0), inViewport: r.bottom > 0 && r.top < innerHeight, rows: rows.length,
        toast: Array.from(document.querySelectorAll('[role=region][aria-label=通知] > *')).map(e=>e.innerText.replace(/\\n+/g,' / ')) };
    })()
  `);
  console.log("\nD. 滚到底重复提交:", JSON.stringify(D));
  await chrome.shot(`${SHOTS}/22-duplicate-while-scrolled.png`);

  // ── E. 空态账号的可点入口再确认 + 首屏折叠位置 ────────────────
  console.log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
