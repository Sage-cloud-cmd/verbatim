// J1-3：提交 B 站链接。按下 → 首次界面变化 → 行出现 → toast；焦点、输入框、重复提交。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, injectObservers, waitTrue, delay } from "./j1_lib.mjs";

const URL1 = "https://www.bilibili.com/video/BV1xx411c7mD";
const log = [];
const say = (...a) => { console.log(...a); log.push(a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ")); };

const chrome = await Chrome.launch({ name: "j1-submit", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await injectObservers(chrome);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(800);

  // ── 输入前：主按钮的可用性与文案 ─────────────────────────────
  const before = await chrome.js(`
    (() => {
      const btn = Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("开始转录"));
      const input = document.querySelector('input[aria-label="视频链接"]');
      const cs = getComputedStyle(btn);
      return {
        btnText: btn.textContent.trim(), btnDisabled: btn.disabled,
        btnRect: (r => ({x:+r.x.toFixed(0), y:+r.y.toFixed(0), w:+r.width.toFixed(0), h:+r.height.toFixed(0)}))(btn.getBoundingClientRect()),
        btnTransition: cs.transition,
        inputValue: input.value, inputPlaceholder: input.placeholder,
        rowCount: document.querySelectorAll("[data-testid=task-row]").length,
        activeElement: document.activeElement.tagName + " " + (document.activeElement.getAttribute("aria-label")||document.activeElement.textContent||"").trim().slice(0,20),
      };
    })()
  `);
  say("提交前:", JSON.stringify(before));

  // ── 空输入时点主按钮（会发生什么）───────────────────────────
  await chrome.click('button.' + (await chrome.js(`(() => { const b = Array.from(document.querySelectorAll("button")).find(x=>x.textContent.includes("开始转录")); return b.className.split(" ")[0]; })()`)));
  await delay(400);
  const emptyPress = await chrome.js(`
    (() => {
      const toasts = Array.from(document.querySelectorAll("[class*=toast],[role=status],li[data-state]")).map(t=>t.innerText.replace(/\\n+/g,' | ').slice(0,160)).filter(Boolean);
      return { toasts, active: document.activeElement.getAttribute("aria-label") || document.activeElement.tagName };
    })()
  `);
  say("空输入点按钮:", JSON.stringify(emptyPress));
  await chrome.shot(`${SHOTS}/03-empty-press-toast.png`);
  await delay(4200); // 让 toast 自己消失

  // ── 输入链接 ────────────────────────────────────────────────
  await chrome.type('input[aria-label="视频链接"]', URL1);
  await delay(300);
  const typed = await chrome.js(`
    (() => {
      const btn = Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("开始转录"));
      const hint = document.getElementById("composer-hint");
      return { btnDisabled: btn.disabled, hint: hint ? hint.innerText.trim().slice(0,120) : null };
    })()
  `);
  say("输入后:", JSON.stringify(typed));

  // ── 装好观察器再按下 ────────────────────────────────────────
  await chrome.js(`
    (() => {
      window.__T = { press: null, firstPaintChange: null, btnLoading: null, row: null, toast: null, inputCleared: null, netStart: null, netEnd: null };
      const btn = Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("开始转录"));
      const input = document.querySelector('input[aria-label="视频链接"]');
      const baseRows = document.querySelectorAll("[data-testid=task-row]").length;
      window.__baseRows = baseRows;
      const btnStyle0 = getComputedStyle(btn).transform + "|" + getComputedStyle(btn).backgroundColor;
      btn.addEventListener("pointerdown", () => { window.__T.press = performance.now(); }, { once: true });
      // 逐帧检查
      const tick = () => {
        const T = window.__T;
        if (T.press !== null) {
          if (T.firstPaintChange === null) {
            const s = getComputedStyle(btn).transform + "|" + getComputedStyle(btn).backgroundColor;
            if (s !== btnStyle0) T.firstPaintChange = performance.now();
          }
          if (T.btnLoading === null && (btn.getAttribute("aria-busy") === "true" || btn.disabled || btn.textContent.includes("正在创建"))) T.btnLoading = performance.now();
          if (T.row === null && document.querySelectorAll("[data-testid=task-row]").length > baseRows) T.row = performance.now();
          if (T.toast === null && document.querySelector("[data-radix-toast-viewport] li, [class*=toastRoot], ol[class*=viewport] li")) T.toast = performance.now();
          if (T.inputCleared === null && input.value === "") T.inputCleared = performance.now();
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      // 记录网络时刻
      const origFetch = window.fetch;
      window.fetch = function (...args) {
        const u = String(args[0]);
        if (u.includes("/api/tasks/url")) window.__T.netStart = performance.now();
        return origFetch.apply(this, args).then(r => { if (u.includes("/api/tasks/url")) window.__T.netEnd = performance.now(); return r; });
      };
      return true;
    })()
  `);

  const btnBox = await chrome.js(`(() => { const b = Array.from(document.querySelectorAll("button")).find(x=>x.textContent.includes("开始转录")); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()`);
  await chrome.clickAt(btnBox.x, btnBox.y);
  await delay(2500);

  const T = await chrome.js(`
    (() => {
      const T = window.__T;
      const rel = (k) => T[k] === null ? null : +(T[k] - T.press).toFixed(1);
      const toastEls = Array.from(document.querySelectorAll("li,div")).filter(e => /已加入转录队列|已直接打开原任务|已开始转录/.test(e.textContent||"") && e.children.length < 6);
      return {
        pressToFirstPaint: rel("firstPaintChange"),
        pressToBtnLoading: rel("btnLoading"),
        pressToNetStart: rel("netStart"),
        pressToNetEnd: rel("netEnd"),
        pressToRow: rel("row"),
        pressToInputCleared: rel("inputCleared"),
        pressToToast: rel("toast"),
        rowsNow: document.querySelectorAll("[data-testid=task-row]").length,
        baseRows: window.__baseRows,
        inputValue: document.querySelector('input[aria-label="视频链接"]').value,
        activeElement: document.activeElement.tagName + "/" + (document.activeElement.getAttribute("aria-label")||document.activeElement.textContent||"").trim().slice(0,24),
        toastText: toastEls.map(e=>e.innerText.replace(/\\n+/g,' | ')).slice(-1)[0] || null,
        toastButtons: toastEls.length ? Array.from(toastEls[toastEls.length-1].querySelectorAll("button,a")).map(b=>b.textContent.trim()) : [],
        firstRowText: (document.querySelector("[data-testid=task-row]")?.innerText||"").replace(/\\n+/g,' | ').slice(0,200),
      };
    })()
  `);
  say("提交时间轴:", JSON.stringify(T, null, 2));
  await chrome.shot(`${SHOTS}/04-after-submit.png`);

  // toast 位置
  const toastBox = await chrome.js(`
    (() => {
      const el = Array.from(document.querySelectorAll("li,div")).find(e => /已加入转录队列/.test(e.textContent||"") && e.children.length < 6);
      if (!el) return null; const r = el.getBoundingClientRect();
      return { top:+r.top.toFixed(0), left:+r.left.toFixed(0), w:+r.width.toFixed(0), h:+r.height.toFixed(0), viewport:[innerWidth,innerHeight] };
    })()
  `);
  say("toast 位置:", JSON.stringify(toastBox));

  await delay(5000);
  // ── 重复提交同一链接 ────────────────────────────────────────
  await chrome.type('input[aria-label="视频链接"]', URL1);
  await delay(200);
  await chrome.js(`window.__T2 = { press: performance.now() };`);
  const btnBox2 = await chrome.js(`(() => { const b = Array.from(document.querySelectorAll("button")).find(x=>x.textContent.includes("开始转录")); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()`);
  const rowsBefore2 = await chrome.js(`document.querySelectorAll("[data-testid=task-row]").length`);
  await chrome.clickAt(btnBox2.x, btnBox2.y);
  await delay(2000);
  const dup = await chrome.js(`
    (() => {
      const toastEls = Array.from(document.querySelectorAll("li,div")).filter(e => e.children.length < 6 && /队列|任务|已/.test(e.textContent||"") && e.getBoundingClientRect().top > 0 && e.getBoundingClientRect().top < 200 && e.getBoundingClientRect().width < 600);
      return {
        rows: document.querySelectorAll("[data-testid=task-row]").length,
        toast: toastEls.map(e=>e.innerText.replace(/\\n+/g,' | ')).slice(-1)[0] || null,
        toastActions: toastEls.length ? Array.from(toastEls[toastEls.length-1].querySelectorAll("button,a")).map(b=>({t:b.textContent.trim(), href:b.getAttribute("href")})) : [],
        location: location.pathname,
        inputValue: document.querySelector('input[aria-label="视频链接"]').value,
      };
    })()
  `);
  say("重复提交 (rowsBefore=" + rowsBefore2 + "):", JSON.stringify(dup, null, 2));
  await chrome.shot(`${SHOTS}/05-duplicate.png`);

  say("console errors:", JSON.stringify(chrome.console_errors()));
} finally {
  await chrome.close();
}
