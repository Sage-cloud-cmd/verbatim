// J1-6/7 补：完成通知的权限时机、bfcache 确认、4G 下详情往返与删除的真实等待。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, injectObservers, trackBytes, delay } from "./j1_lib.mjs";

const G4 = { offline: false, downloadThroughput: (9*1024*1024)/8, uploadThroughput: (3*1024*1024)/8, latency: 170 };
const OFF = { offline: false, downloadThroughput: -1, uploadThroughput: -1, latency: 0 };

const chrome = await Chrome.launch({ name: "j1-misc", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await injectObservers(chrome);
  // 记录是否有 Notification.requestPermission 被自动调用
  await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__permCalls = [];
    if (window.Notification) {
      const orig = Notification.requestPermission;
      Notification.requestPermission = function (...a) { window.__permCalls.push(performance.now()); return orig ? orig.apply(this, a) : Promise.resolve("default"); };
    }
    window.addEventListener("pageshow", (e) => { window.__pageshow = window.__pageshow || []; window.__pageshow.push({ persisted: e.persisted, t: performance.now() }); });
  ` });
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(2500);

  // ── A. 通知权限：进页面会不会自动申请 ────────────────────────
  console.log("A. 进页面 2.5s 内自动申请通知权限次数:", await chrome.js(`(window.__permCalls||[]).length`),
    "· Notification.permission =", await chrome.js(`window.Notification ? Notification.permission : "无 Notification"`));
  // 入口有多深
  const avatarPt = await chrome.js(`(() => { const b = document.querySelector('button[aria-label="账号与设置"]'); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
  await chrome.clickAt(avatarPt.x, avatarPt.y);
  await delay(600);
  const menuItems = await chrome.js(`Array.from(document.querySelectorAll('[role=menu] [role=menuitem],[role=menu] [role=menuitemcheckbox],[role=menu] [role=menuitemradio],[role=menu] [class*=label]')).map(i=>i.textContent.trim())`);
  console.log("   头像菜单共", menuItems.length, "项:", JSON.stringify(menuItems));
  const noticeIdx = menuItems.findIndex(t => t.includes("完成时通知我"));
  console.log("   「完成时通知我」是第", noticeIdx + 1, "项 → 入口深度：2 次点击（头像 → 勾选）");
  await chrome.shot(`${SHOTS}/20-avatar-menu.png`);
  await chrome.key("Escape");
  await delay(400);

  // ── B. bfcache 确认 + 4G 下详情往返 ─────────────────────────
  const bytes = trackBytes(chrome);
  await chrome.send("Network.emulateNetworkConditions", G4);
  await chrome.js(`
    (() => {
      window.__N = { press: null, unload: null };
      window.addEventListener("pagehide", () => { window.__N.unload = performance.now(); });
      return true;
    })()
  `);
  bytes.reset();
  const linkPt = await chrome.js(`(() => { const a = document.querySelector("[data-testid=task-row] a[class*=rowButton]"); a.scrollIntoView({block:"center"}); const r = a.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()`);
  const tPress = Date.now();
  await chrome.clickAt(linkPt.x, linkPt.y);
  // 等详情页出现主内容
  let tContent = null;
  for (let i = 0; i < 200; i++) {
    await delay(50);
    const ok = await chrome.js(`location.pathname.startsWith("/tasks/") && document.readyState === "complete" && !!document.querySelector("h1, [class*=transcript], [class*=panel]")`).catch(()=>false);
    if (ok) { tContent = Date.now() - tPress; break; }
  }
  const detailPerf = await chrome.js(`
    (() => { const nav = performance.getEntriesByType("navigation")[0]||{}; const p = Object.fromEntries(performance.getEntriesByType("paint").map(x=>[x.name, +x.startTime.toFixed(0)]));
      return { responseEnd: +(nav.responseEnd||0).toFixed(0), fcp: p["first-contentful-paint"]??null, load: +(nav.loadEventEnd||0).toFixed(0) }; })()
  `);
  const detReq = bytes.all().filter(r => r.url.startsWith("http"));
  console.log("\nB. 4G 下 工作台 → 详情:", `点击到内容可见 ${tContent}ms`, JSON.stringify(detailPerf));
  console.log("   传输:", detReq.length, "请求 /", (detReq.reduce((s,r)=>s+(r.encoded||0),0)/1024).toFixed(0)+"KB");

  bytes.reset();
  const tBack = Date.now();
  await chrome.js(`history.back()`);
  let backMs = null;
  for (let i = 0; i < 200; i++) {
    await delay(30);
    const ok = await chrome.js(`location.pathname === "/" && !!document.querySelector("[data-testid=task-row]")`).catch(()=>false);
    if (ok) { backMs = Date.now() - tBack; break; }
  }
  await delay(600);
  const backInfo = await chrome.js(`({ pageshow: window.__pageshow||null, reqs: null, filter: (document.querySelector('[role=tab][aria-selected=true]')||{}).textContent, scrollY: Math.round(scrollY) })`);
  const backReq = bytes.all().filter(r => r.url.startsWith("http"));
  console.log("   4G 下 后退 → 工作台:", backMs + "ms;", JSON.stringify(backInfo));
  console.log("   后退传输:", backReq.length, "请求 /", (backReq.reduce((s,r)=>s+(r.encoded||0),0)/1024).toFixed(0)+"KB",
    JSON.stringify(backReq.map(r=>r.type+":"+r.url.split("/").pop().slice(0,26))));

  // ── C. 4G 下删除一条：确认 → 行消失 ──────────────────────────
  await delay(500);
  const pt = await chrome.js(`(() => { const rows = Array.from(document.querySelectorAll("[data-testid=task-row]")); const r = rows.find(x=>x.dataset.state==="pending")||rows[0]; r.scrollIntoView({block:"center"}); window.__r = r; return true; })()`);
  await delay(300);
  const mpt = await chrome.js(`(() => { const b = window.__r.querySelector("button[class*=iconButton]"); const r = b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
  await chrome.clickAt(mpt.x, mpt.y);
  await delay(500);
  await chrome.clickText("删除任务");
  await delay(500);
  await chrome.js(`window.__DD = { press: null, gone: null }; window.__n0 = document.querySelectorAll("[data-testid=task-row]").length;
    const cb = Array.from(document.querySelectorAll("button")).find(b=>b.textContent.includes("确认删除"));
    cb.addEventListener("pointerdown", () => { window.__DD.press = performance.now(); }, {once:true});
    (function t(){ if (window.__DD.press!==null && window.__DD.gone===null && document.querySelectorAll("[data-testid=task-row]").length < window.__n0) window.__DD.gone = performance.now(); requestAnimationFrame(t); })();`);
  await chrome.clickText("确认删除？");
  await delay(2500);
  console.log("\nC. 4G 下 确认删除 → 行消失:", await chrome.js(`window.__DD.gone===null?null:+(window.__DD.gone-window.__DD.press).toFixed(0)`), "ms");
  await chrome.send("Network.emulateNetworkConditions", OFF);

  // ── D. 刷新后状态是否记住（筛选 / 主题）─────────────────────
  await chrome.clickText("已完成 7").catch(async () => { await chrome.js(`Array.from(document.querySelectorAll('[role=tab]')).find(t=>t.textContent.includes("已完成")).click()`); });
  await delay(600);
  await chrome.js(`window.scrollTo(0, 500)`);
  await delay(300);
  const pre = await chrome.js(`({ filter: (document.querySelector('[role=tab][aria-selected=true]')||{}).textContent, scrollY: Math.round(scrollY) })`);
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(1200);
  const post = await chrome.js(`({ filter: (document.querySelector('[role=tab][aria-selected=true]')||{}).textContent, scrollY: Math.round(scrollY), url: location.href })`);
  console.log("\nD. 刷新前:", JSON.stringify(pre), "→ 刷新后:", JSON.stringify(post));

  // ── E. 双击提交是否只发一次 ──────────────────────────────────
  await chrome.js(`document.querySelector('input[aria-label="视频链接"]').focus()`);
  await chrome.send("Input.insertText", { text: "https://www.bilibili.com/video/BV1GJ411x7h7" });
  await delay(200);
  await chrome.js(`window.__posts = 0; const of = window.fetch; window.fetch = function(...a){ if (String(a[0]).includes("/api/tasks/url")) window.__posts++; return of.apply(this,a); };`);
  const bpt = await chrome.js(`(() => { const b = Array.from(document.querySelectorAll("button")).find(x=>x.textContent.includes("开始转录")); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
  await chrome.send("Input.dispatchMouseEvent", { type: "mousePressed", x: bpt.x, y: bpt.y, button: "left", clickCount: 1 });
  await chrome.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: bpt.x, y: bpt.y, button: "left", clickCount: 1 });
  await chrome.send("Input.dispatchMouseEvent", { type: "mousePressed", x: bpt.x, y: bpt.y, button: "left", clickCount: 2 });
  await chrome.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: bpt.x, y: bpt.y, button: "left", clickCount: 2 });
  await delay(2000);
  console.log("\nE. 双击「开始转录」发出的 POST 次数:", await chrome.js(`window.__posts`));

  console.log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
