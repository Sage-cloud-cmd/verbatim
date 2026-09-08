// J1-7/8：详情往返的状态保留、筛选切换、⌘K 搜索。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, injectObservers, trackBytes, delay } from "./j1_lib.mjs";

const chrome = await Chrome.launch({ name: "j1-nav", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await injectObservers(chrome);
  const bytes = trackBytes(chrome);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(1200);

  // ── A. 筛选切换：即时性 + 动画时长 ───────────────────────────
  await chrome.js(`
    (() => {
      window.__f = [];
      const t0 = performance.now();
      window.__ft0 = t0;
      const tabs = Array.from(document.querySelectorAll('[role=tab]'));
      window.__tabs = tabs;
      return tabs.map(t => t.textContent.trim());
    })()
  `);
  const tabNames = await chrome.js(`Array.from(document.querySelectorAll('[role=tab]')).map(t=>t.textContent.trim())`);
  console.log("A. 筛选项:", JSON.stringify(tabNames));

  for (const name of ["已完成", "失败", "进行中", "全部"]) {
    await chrome.js(`
      (() => {
        const tab = Array.from(document.querySelectorAll('[role=tab]')).find(t => t.textContent.includes(${JSON.stringify(name)}));
        window.__S = { press: null, thumbMoved: null, listChanged: null, settled: null };
        const before = document.querySelectorAll("[data-testid=task-row]").length;
        const thumb = document.querySelector('[class*=segThumb]');
        const thumb0 = thumb ? getComputedStyle(thumb).transform : null;
        tab.addEventListener("pointerdown", () => { window.__S.press = performance.now(); }, {once:true});
        let lastLen = before, stableSince = null;
        (function tick(){
          const S = window.__S;
          if (S.press !== null) {
            const len = document.querySelectorAll("[data-testid=task-row]").length;
            if (S.listChanged === null && len !== before) S.listChanged = performance.now();
            const th = document.querySelector('[class*=segThumb]');
            if (S.thumbMoved === null && th && getComputedStyle(th).transform !== thumb0) S.thumbMoved = performance.now();
            // 稳定：thumb transform 与行数连续 250ms 不变
            const sig = (th ? getComputedStyle(th).transform : "") + "|" + len;
            if (window.__lastSig !== sig) { window.__lastSig = sig; stableSince = performance.now(); }
            else if (stableSince && performance.now() - stableSince > 250 && S.settled === null) S.settled = stableSince;
          }
          requestAnimationFrame(tick);
        })();
        const r = tab.getBoundingClientRect();
        window.__tabPoint = { x: r.left + r.width/2, y: r.top + r.height/2 };
        return true;
      })()
    `);
    const p = await chrome.js(`window.__tabPoint`);
    await chrome.clickAt(p.x, p.y);
    await delay(1200);
    const S = await chrome.js(`(() => { const S = window.__S; const rel = k => S[k]===null?null:+(S[k]-S.press).toFixed(0); return { thumb: rel("thumbMoved"), list: rel("listChanged"), settled: rel("settled"), rows: document.querySelectorAll("[data-testid=task-row]").length }; })()`);
    console.log(`   切到「${name}」: thumb 首帧 ${S.thumb}ms · 列表变化 ${S.list}ms · 稳定 ${S.settled}ms · 行数 ${S.rows}`);
  }
  const segCss = await chrome.js(`(() => { const th = document.querySelector('[class*=segThumb]'); const seg = document.querySelector('[role=tab]'); return { thumb: getComputedStyle(th).transition, tab: getComputedStyle(seg).transition }; })()`);
  console.log("   段控件 CSS transition:", JSON.stringify(segCss));

  // ── B. 切到「已完成」+ 滚动 + 打开详情 + 后退 ─────────────────
  await chrome.clickText("已完成 7");
  await delay(600);
  await chrome.js(`window.scrollTo(0, 700)`);
  await delay(400);
  const beforeNav = await chrome.js(`({ filter: (document.querySelector('[role=tab][aria-selected=true]')||{}).textContent, scrollY: Math.round(scrollY), rows: document.querySelectorAll("[data-testid=task-row]").length })`);
  console.log("\nB. 离开前:", JSON.stringify(beforeNav));

  bytes.reset();
  const t0 = Date.now();
  const href = await chrome.js(`(() => { const a = document.querySelectorAll("[data-testid=task-row] a[class*=rowButton]")[1] || document.querySelector("[data-testid=task-row] a[class*=rowButton]"); const r = a.getBoundingClientRect(); window.__detailHref = a.getAttribute("href"); return { x: r.left+r.width/2, y: r.top+r.height/2, href: a.getAttribute("href") }; })()`);
  await chrome.clickAt(href.x, href.y);
  await delay(2500);
  const onDetail = await chrome.js(`({ path: location.pathname, title: document.title })`);
  const detailReqs = bytes.all().filter(r => r.url.startsWith("http"));
  console.log("   点「查看文稿」→", JSON.stringify(onDetail), `耗时 ${Date.now()-t0}ms`);
  console.log("   详情页请求:", detailReqs.length, "条,", (detailReqs.reduce((s,r)=>s+(r.encoded||0),0)/1024).toFixed(0) + "KB;",
    JSON.stringify(detailReqs.filter(r=>r.type==="Script"||r.type==="Stylesheet").map(r=>r.url.split("/").pop()+" "+(r.encoded/1024).toFixed(0)+"KB")));

  bytes.reset();
  await injectObservers(chrome);
  const tBack = Date.now();
  await chrome.send("Page.navigate", { url: "javascript:void(0)" }).catch(()=>{});
  await chrome.js(`history.back()`);
  await delay(2500);
  const afterBack = await chrome.js(`({ path: location.pathname, filter: (document.querySelector('[role=tab][aria-selected=true]')||{}).textContent, scrollY: Math.round(scrollY), rows: document.querySelectorAll("[data-testid=task-row]").length, navType: (performance.getEntriesByType("navigation")[0]||{}).type, marks: window.__marks||null })`);
  const backReqs = bytes.all().filter(r => r.url.startsWith("http"));
  console.log("   后退后:", JSON.stringify(afterBack), `耗时 ${Date.now()-tBack}ms`);
  console.log("   后退时的请求:", backReqs.length, "条,", (backReqs.reduce((s,r)=>s+(r.encoded||0),0)/1024).toFixed(0)+"KB", JSON.stringify(backReqs.map(r=>`${r.type}:${r.url.split("/").pop().slice(0,28)}`)));
  await chrome.shot(`${SHOTS}/15-after-back.png`);

  // ── C. ⌘K 搜索 ───────────────────────────────────────────────
  await delay(500);
  await chrome.js(`
    (() => {
      window.__K = { press: performance.now(), open: null, focus: null };
      (function t(){
        const K = window.__K;
        const d = document.querySelector('[role=dialog]');
        if (K.open === null && d) K.open = performance.now();
        if (K.focus === null && document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute("aria-label") === "搜索关键词") K.focus = performance.now();
        requestAnimationFrame(t);
      })();
      return true;
    })()
  `);
  await chrome.key("k", 4); // Meta
  await delay(900);
  const K = await chrome.js(`(() => { const K = window.__K; const rel=k=>K[k]===null?null:+(K[k]-K.press).toFixed(0); return { open: rel("open"), focus: rel("focus"), active: document.activeElement.getAttribute("aria-label")||document.activeElement.tagName, dialog: !!document.querySelector('[role=dialog]') }; })()`);
  console.log("\nC. ⌘K:", JSON.stringify(K));
  const dlgCss = await chrome.js(`(() => { const d = document.querySelector('[role=dialog]'); if(!d) return null; const cs = getComputedStyle(d); const ov = d.parentElement; return { transition: cs.transition, animation: cs.animation, rect: (r=>({top:+r.top.toFixed(0),left:+r.left.toFixed(0),w:+r.width.toFixed(0),h:+r.height.toFixed(0)}))(d.getBoundingClientRect()) }; })()`);
  console.log("   弹层:", JSON.stringify(dlgCss));

  // 输入搜索词，量 debounce → 结果
  await chrome.js(`
    (() => {
      window.__Q = { type: null, req: null, res: null, render: null };
      const of = window.fetch;
      window.fetch = function(...a){ const u = String(a[0]); if (u.includes("/api/search")) { window.__Q.req = performance.now(); return of.apply(this,a).then(r=>{window.__Q.res=performance.now(); return r;}); } return of.apply(this,a); };
      (function t(){ if (window.__Q.render === null && document.querySelector('[class*=searchHit], [class*=searchGroup]')) window.__Q.render = performance.now(); requestAnimationFrame(t); })();
      return true;
    })()
  `);
  await chrome.js(`window.__Q.type = performance.now();`);
  await chrome.type('input[aria-label="搜索关键词"]', "知识");
  await delay(2500);
  const Q = await chrome.js(`(() => { const Q=window.__Q; const rel=k=>Q[k]===null?null:+(Q[k]-Q.type).toFixed(0); return { req: rel("req"), res: rel("res"), render: rel("render"), hits: document.querySelectorAll('[class*=searchHit]').length, groups: document.querySelectorAll('[class*=searchGroup]').length, note: (document.querySelector('[class*=searchNote]')||{}).textContent }; })()`);
  console.log("   输入「知识」→ 请求 " + Q.req + "ms · 响应 " + Q.res + "ms · 渲染 " + Q.render + "ms · 命中组 " + Q.groups + " 行 " + Q.hits, "note:", Q.note);
  await chrome.shot(`${SHOTS}/16-search.png`);

  // 键盘能否走完：Tab 到第一条结果 → Enter
  const kb = await chrome.js(`
    (() => {
      const focusables = Array.from(document.querySelectorAll('[role=dialog] a, [role=dialog] button, [role=dialog] input')).map(e => (e.getAttribute("aria-label")||e.textContent||e.tagName).trim().slice(0,28));
      return focusables;
    })()
  `);
  console.log("   弹层内可聚焦元素顺序:", JSON.stringify(kb.slice(0, 10)), "共", kb.length);

  // Esc 关闭 + 焦点还原
  await chrome.key("Escape");
  await delay(600);
  console.log("   Esc 后 activeElement:", await chrome.js(`document.activeElement.tagName + "/" + (document.activeElement.textContent||"").trim().slice(0,20)`), "dialog:", await chrome.js(`!!document.querySelector('[role=dialog]')`));

  console.log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
