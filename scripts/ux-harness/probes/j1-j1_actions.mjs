// J1-9/10：失败任务的重试与删除（步数 / 确认 / 乐观更新 / 撤销），以及动画时长盘点。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, injectObservers, delay } from "./j1_lib.mjs";

const TOASTS = `Array.from(document.querySelectorAll('[role=region][aria-label=通知] > *')).map(el => ({text: el.innerText.replace(/\\n+/g,' / ').trim(), actions: Array.from(el.querySelectorAll('button,a')).map(b=>(b.getAttribute('aria-label')||b.textContent||'').trim())}))`;

const chrome = await Chrome.launch({ name: "j1-actions", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await injectObservers(chrome);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(1000);

  // ── A. 失败行的重试：可点吗？几步？────────────────────────────
  const failed = await chrome.js(`
    (() => {
      const rows = Array.from(document.querySelectorAll("[data-testid=task-row]")).filter(r => r.dataset.state === "failed");
      return rows.map(r => {
        const btn = r.querySelector("button[class*=retryButton]");
        return {
          title: (r.querySelector("a")||{}).textContent,
          text: r.innerText.replace(/\\n+/g,' / '),
          retryBtn: btn ? { text: btn.textContent.trim(), disabled: btn.disabled, aria: btn.getAttribute("aria-label") } : null,
        };
      });
    })()
  `);
  console.log("A. 失败行:", JSON.stringify(failed, null, 1));

  // ── B. 删除：步数与确认方式 ───────────────────────────────────
  const steps = [];
  const menuBtn = await chrome.js(`(() => { const r = Array.from(document.querySelectorAll("[data-testid=task-row]")).filter(x=>x.dataset.state==="failed")[0]; const b = r.querySelector("button[class*=iconButton]"); b.scrollIntoView({block:"center"}); window.__row = r; return true; })()`);
  await delay(400);
  const menuPt = await chrome.js(`(() => { const b = window.__row.querySelector("button[class*=iconButton]"); const rect = b.getBoundingClientRect(); return { x: rect.left+rect.width/2, y: rect.top+rect.height/2 }; })()`);
  await chrome.js(`window.__M = { press: performance.now(), open: null }; (function t(){ if (window.__M.open === null && document.querySelector('[role=menu]')) window.__M.open = performance.now(); requestAnimationFrame(t); })();`);
  await chrome.clickAt(menuPt.x, menuPt.y);
  await delay(700);
  steps.push("① 点行尾「…」");
  const menuInfo = await chrome.js(`
    (() => {
      const m = document.querySelector('[role=menu]');
      const cs = m ? getComputedStyle(m) : null;
      return { openMs: window.__M.open === null ? null : +(window.__M.open - window.__M.press).toFixed(0),
        items: Array.from(document.querySelectorAll('[role=menuitem]')).map(i=>({t:i.textContent.trim(), disabled: i.getAttribute("aria-disabled")==="true"})),
        animation: cs ? cs.animation : null,
        active: document.activeElement.textContent.trim().slice(0,20) };
    })()
  `);
  console.log("\nB. 行菜单:", JSON.stringify(menuInfo, null, 1));
  await chrome.shot(`${SHOTS}/17-row-menu.png`);

  await chrome.js(`window.__D = { press: performance.now(), confirm: null, gone: null }; window.__rows0 = document.querySelectorAll("[data-testid=task-row]").length; (function t(){ const D=window.__D; if (D.confirm===null && Array.from(document.querySelectorAll("button")).some(b=>b.textContent.includes("确认删除"))) D.confirm = performance.now(); if (D.gone===null && document.querySelectorAll("[data-testid=task-row]").length < window.__rows0) D.gone = performance.now(); requestAnimationFrame(t); })();`);
  await chrome.clickText("删除任务");
  await delay(700);
  steps.push("② 菜单里点「删除任务」");
  const confirmInfo = await chrome.js(`
    (() => {
      const btn = Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("确认删除"));
      return { confirmMs: window.__D.confirm===null?null:+(window.__D.confirm - window.__D.press).toFixed(0),
        confirmText: btn ? btn.textContent.trim() : null,
        confirmIsInline: !!btn && !btn.closest('[role=dialog]'),
        active: document.activeElement.textContent.trim().slice(0,20),
        rowActions: Array.from((document.querySelector("[data-testid=task-row][data-state=failed]")||document.body).querySelectorAll("button,a")).map(b=>b.textContent.trim()) };
    })()
  `);
  console.log("   确认态:", JSON.stringify(confirmInfo));
  await chrome.shot(`${SHOTS}/18-delete-confirm.png`);
  await chrome.clickText("确认删除？");
  await delay(1500);
  steps.push("③ 点「确认删除？」");
  const afterDel = await chrome.js(`({ removedMs: window.__D.gone===null?null:+(window.__D.gone - window.__D.press).toFixed(0), rows: document.querySelectorAll("[data-testid=task-row]").length, rows0: window.__rows0, toasts: ${TOASTS} })`);
  console.log("   删除结果:", JSON.stringify(afterDel), "步数:", steps.length, steps.join(" → "));
  await delay(4500);

  // ── C. 重试：点一次就走？──────────────────────────────────────
  const retryPoint = await chrome.js(`(() => { const r = Array.from(document.querySelectorAll("[data-testid=task-row]")).filter(x=>x.dataset.state==="failed")[0]; if(!r) return null; const b = r.querySelector("button[class*=retryButton]"); if(!b) return null; b.scrollIntoView({block:"center"}); if(b.disabled) return {disabled:true, aria: b.getAttribute("aria-label")}; const rect=b.getBoundingClientRect(); return {x:rect.left+rect.width/2,y:rect.top+rect.height/2}; })()`);
  console.log("\nC. 重试按钮:", JSON.stringify(retryPoint));
  if (retryPoint && !retryPoint.disabled) {
    await chrome.js(`window.__R = { press: performance.now(), changed: null }; window.__st0 = document.querySelector("[data-testid=task-row][data-state=failed]").dataset.state; (function t(){ const r = document.querySelector("[data-testid=task-row]"); if (window.__R.changed===null && document.querySelectorAll("[data-testid=task-row][data-state=failed]").length < 1) window.__R.changed = performance.now(); requestAnimationFrame(t); })();`);
    await chrome.clickAt(retryPoint.x, retryPoint.y);
    await delay(2000);
    console.log("   重试后:", JSON.stringify(await chrome.js(`({ changedMs: window.__R.changed===null?null:+(window.__R.changed-window.__R.press).toFixed(0), toasts: ${TOASTS}, states: Array.from(document.querySelectorAll("[data-testid=task-row]")).slice(0,4).map(r=>r.dataset.state) })`)));
  }
  await delay(4500);

  // ── D. 动画时长盘点 ───────────────────────────────────────────
  const anim = await chrome.js(`
    (() => {
      const out = [];
      const seen = new Set();
      for (const el of document.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        const dur = cs.transitionDuration, adur = cs.animationDuration;
        const cls = (typeof el.className === "string" ? el.className : "").split(" ")[0] || el.tagName;
        const nums = [...dur.split(", "), ...adur.split(", ")].map(s => parseFloat(s) * (s.includes("ms") ? 1 : 1000)).filter(n => n > 0);
        if (!nums.length) continue;
        const max = Math.max(...nums);
        const key = cls + "|" + max;
        if (seen.has(key) || max <= 0) continue;
        seen.add(key);
        out.push({ el: el.tagName + "." + cls, ms: max, props: cs.transitionProperty + " / " + cs.animationName });
      }
      return out.sort((a,b)=>b.ms-a.ms).slice(0, 30);
    })()
  `);
  console.log("\nD. 页面上最长的动画（ms 降序）:");
  for (const a of anim) console.log("   ", a.ms + "ms", a.el, "|", a.props.slice(0, 90));

  // tokens
  const tokens = await chrome.js(`
    (() => {
      const cs = getComputedStyle(document.documentElement);
      const out = {};
      for (const k of ["--dur-instant","--dur-fast","--dur-base","--dur-slow","--dur-tick","--stagger"]) out[k] = cs.getPropertyValue(k).trim();
      return out;
    })()
  `);
  console.log("   动效 token:", JSON.stringify(tokens));

  console.log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
