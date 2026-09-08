// J1-3 续：按下反馈、重复提交、节流下的「按下→行出现」、回车提交。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, injectObservers, delay } from "./j1_lib.mjs";

const TOASTS = `Array.from(document.querySelectorAll('[role=region][aria-label=通知] > *')).map(el => ({
  text: el.innerText.replace(/\\n+/g, ' / ').trim(),
  actions: Array.from(el.querySelectorAll('button,a')).map(b => (b.getAttribute('aria-label')||b.textContent||'').trim()),
  rect: (r => ({top:+r.top.toFixed(0), left:+r.left.toFixed(0), w:+r.width.toFixed(0), h:+r.height.toFixed(0)}))(el.getBoundingClientRect()),
}))`;

const chrome = await Chrome.launch({ name: "j1-submit2", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await injectObservers(chrome);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(1000);

  const btnCenter = async () => chrome.js(`(() => { const b = Array.from(document.querySelectorAll("button")).find(x=>x.textContent.includes("开始转录")); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()`);

  // ── A. pointer-down 视觉反馈（按住不放）────────────────────────
  const before = await chrome.js(`(() => { const b = Array.from(document.querySelectorAll("button")).find(x=>x.textContent.includes("开始转录")); const cs=getComputedStyle(b); return {transform: cs.transform, bg: cs.backgroundColor, shadow: cs.boxShadow}; })()`);
  const c = await btnCenter();
  await chrome.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x, y: c.y });
  await delay(120);
  const hover = await chrome.js(`(() => { const b = Array.from(document.querySelectorAll("button")).find(x=>x.textContent.includes("开始转录")); const cs=getComputedStyle(b); return {transform: cs.transform, bg: cs.backgroundColor, shadow: cs.boxShadow}; })()`);
  await chrome.send("Input.dispatchMouseEvent", { type: "mousePressed", x: c.x, y: c.y, button: "left", clickCount: 1 });
  await delay(120);
  const down = await chrome.js(`(() => { const b = Array.from(document.querySelectorAll("button")).find(x=>x.textContent.includes("开始转录")); const cs=getComputedStyle(b); return {transform: cs.transform, bg: cs.backgroundColor, shadow: cs.boxShadow}; })()`);
  await chrome.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: c.x, y: c.y, button: "left", clickCount: 1 });
  await delay(300);
  console.log("A. 主按钮 pointer 反馈:");
  console.log("   idle  ", JSON.stringify(before));
  console.log("   hover ", JSON.stringify(hover));
  console.log("   down  ", JSON.stringify(down));

  // 行操作按钮 / 分段筛选的按下反馈
  const rowBtn = await chrome.js(`(() => { const a = document.querySelector("[data-testid=task-row] a[class*=rowButton]") || document.querySelector("[data-testid=task-row] [data-press=lift]"); if(!a) return null; const r=a.getBoundingClientRect(); const cs=getComputedStyle(a); return {x:r.left+r.width/2,y:r.top+r.height/2, transform:cs.transform, text:a.textContent.trim()}; })()`);
  if (rowBtn) {
    await chrome.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rowBtn.x, y: rowBtn.y });
    await delay(100);
    await chrome.send("Input.dispatchMouseEvent", { type: "mousePressed", x: rowBtn.x, y: rowBtn.y, button: "left", clickCount: 1 });
    await delay(100);
    const rd = await chrome.js(`(() => { const a = document.querySelector("[data-testid=task-row] a[class*=rowButton]") || document.querySelector("[data-testid=task-row] [data-press=lift]"); const cs=getComputedStyle(a); return {transform:cs.transform, bg:cs.backgroundColor}; })()`);
    await chrome.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
    await chrome.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 5, y: 5, button: "left", clickCount: 1 });
    console.log("   行按钮 idle transform:", rowBtn.transform, "→ down:", JSON.stringify(rd));
  }
  await delay(600);

  // ── B. 4G 节流下按下 → 行出现 ────────────────────────────────
  await chrome.send("Network.emulateNetworkConditions", { offline: false, downloadThroughput: (9*1024*1024)/8, uploadThroughput: (3*1024*1024)/8, latency: 170 });
  const URL2 = "https://www.bilibili.com/video/BV1GJ411x7h7";
  await chrome.type('input[aria-label="视频链接"]', URL2);
  await delay(300);
  await chrome.js(`
    (() => {
      window.__T = {press:null, loading:null, row:null, toast:null};
      const btn = Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("开始转录"));
      const base = document.querySelectorAll("[data-testid=task-row]").length;
      window.__base = base;
      btn.addEventListener("pointerdown", () => { window.__T.press = performance.now(); }, {once:true});
      const tick = () => {
        const T = window.__T;
        if (T.press !== null) {
          if (T.loading === null && (btn.disabled || btn.getAttribute("aria-busy")==="true" || btn.textContent.includes("正在创建"))) T.loading = performance.now();
          if (T.row === null && document.querySelectorAll("[data-testid=task-row]").length > base) T.row = performance.now();
          if (T.toast === null && document.querySelector("[role=region][aria-label=通知] > *")) T.toast = performance.now();
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return true;
    })()
  `);
  const c2 = await btnCenter();
  await chrome.clickAt(c2.x, c2.y);
  await delay(3000);
  const T = await chrome.js(`(() => { const T=window.__T; const rel=k=>T[k]===null?null:+(T[k]-T.press).toFixed(0); return {loading:rel("loading"), toast:rel("toast"), row:rel("row"), rows:document.querySelectorAll("[data-testid=task-row]").length, base:window.__base}; })()`);
  console.log("\nB. 4G(170ms RTT) 提交时间轴 (相对 pointerdown, ms):", JSON.stringify(T));
  console.log("   toasts:", JSON.stringify(await chrome.js(TOASTS)));
  await chrome.shot(`${SHOTS}/06-submit-4g.png`);
  await delay(4500);

  // ── C. 重复提交同一链接 ──────────────────────────────────────
  await chrome.type('input[aria-label="视频链接"]', URL2);
  await delay(300);
  const rowsBefore = await chrome.js(`document.querySelectorAll("[data-testid=task-row]").length`);
  const c3 = await btnCenter();
  await chrome.clickAt(c3.x, c3.y);
  await delay(2000);
  console.log("\nC. 重复提交（rowsBefore=" + rowsBefore + "）:");
  console.log("   toasts:", JSON.stringify(await chrome.js(TOASTS), null, 1));
  console.log("   after:", JSON.stringify(await chrome.js(`({rows: document.querySelectorAll("[data-testid=task-row]").length, path: location.pathname, input: document.querySelector('input[aria-label="视频链接"]').value, active: document.activeElement.tagName + "/" + (document.activeElement.textContent||"").trim().slice(0,16)})`)));
  await chrome.shot(`${SHOTS}/07-duplicate.png`);
  await delay(4500);

  // ── D. 回车提交（键盘触发是否也走同一条路 / 有没有动画）──────
  const URL3 = "https://www.bilibili.com/video/BV1Ab411f7ZL";
  await chrome.type('input[aria-label="视频链接"]', URL3);
  await delay(200);
  const rowsD = await chrome.js(`document.querySelectorAll("[data-testid=task-row]").length`);
  await chrome.js(`window.__t0 = performance.now(); window.__rowT = null; (function tick(){ if(window.__rowT===null && document.querySelectorAll("[data-testid=task-row]").length > ${rowsD}) window.__rowT = performance.now(); requestAnimationFrame(tick); })();`);
  await chrome.key("Enter");
  await delay(2500);
  const D = await chrome.js(`({ ms: window.__rowT===null?null:+(window.__rowT-window.__t0).toFixed(0), rows: document.querySelectorAll("[data-testid=task-row]").length, input: document.querySelector('input[aria-label="视频链接"]').value, active: document.activeElement.getAttribute("aria-label")||document.activeElement.tagName })`);
  console.log("\nD. 回车提交:", JSON.stringify(D));
  console.log("   toasts:", JSON.stringify(await chrome.js(TOASTS)));

  // ── E. 新行是否有「刚落下」的动画 / 插在哪里 ───────────────────
  const E = await chrome.js(`
    (() => {
      const rows = Array.from(document.querySelectorAll("[data-testid=task-row]"));
      return rows.slice(0,3).map(r => ({ fresh: r.dataset.fresh||null, state: r.dataset.state, title: (r.querySelector("a")||{}).textContent }));
    })()
  `);
  console.log("   前三行:", JSON.stringify(E));
  console.log("console errors:", JSON.stringify(chrome.console_errors()));
} finally {
  await chrome.close();
}
