// J1-11：纯键盘走完 登录 → 提交链接 → 打开详情；以及删除后的焦点落点。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, injectObservers, delay } from "./j1_lib.mjs";

const ACTIVE = `(() => { const a = document.activeElement; if (!a || a === document.body) return "BODY(焦点丢失)";
  return a.tagName.toLowerCase() + (a.id ? "#"+a.id : "") + "[" + ((a.getAttribute("aria-label")||a.getAttribute("placeholder")||a.textContent||"").trim().replace(/\\s+/g," ").slice(0,26)) + "]"; })()`;

const chrome = await Chrome.launch({ name: "j1-kb", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await injectObservers(chrome);

  // ── A. 登录页：只用键盘 ──────────────────────────────────────
  await chrome.goto(`${BASE}/login`, "#auth-email");
  await delay(600);
  const seq = [];
  seq.push(["初始", await chrome.js(ACTIVE)]);
  for (let i = 0; i < 8; i++) {
    await chrome.key("Tab");
    await delay(90);
    seq.push([`Tab×${i+1}`, await chrome.js(ACTIVE)]);
  }
  console.log("A. 登录页 Tab 顺序:");
  for (const [k, v] of seq) console.log("   ", k, "→", v);

  // 回到邮箱，键盘填写并 Enter 提交
  await chrome.js(`document.getElementById("auth-email").focus()`);
  await chrome.send("Input.insertText", { text: "member-active-2@example.test" });
  await chrome.key("Tab"); await delay(60);
  console.log("   Tab 后:", await chrome.js(ACTIVE));
  await chrome.send("Input.insertText", { text: "probe-pass-12345" });
  await chrome.key("Enter");
  await delay(2500);
  console.log("   Enter 提交 →", await chrome.js(`location.pathname`), "焦点:", await chrome.js(ACTIVE));

  // ── B. 工作台：Tab 顺序 ─────────────────────────────────────
  await delay(1200);
  const wb = [];
  await chrome.js(`document.body.focus(); if (document.activeElement !== document.body) document.activeElement.blur();`);
  for (let i = 0; i < 14; i++) {
    await chrome.key("Tab");
    await delay(80);
    wb.push([`Tab×${i+1}`, await chrome.js(ACTIVE)]);
  }
  console.log("\nB. 工作台 Tab 顺序（从页首）:");
  for (const [k, v] of wb) console.log("   ", k, "→", v);

  // ── C. 键盘提交链接 ─────────────────────────────────────────
  await chrome.js(`document.querySelector('input[aria-label="视频链接"]').focus()`);
  await chrome.send("Input.insertText", { text: "https://www.bilibili.com/video/BV1Ab411f7ZL" });
  await delay(200);
  const rows0 = await chrome.js(`document.querySelectorAll("[data-testid=task-row]").length`);
  await chrome.js(`window.__t0 = performance.now(); window.__row = null; (function t(){ if(window.__row===null && document.querySelectorAll("[data-testid=task-row]").length > ${rows0}) window.__row = performance.now(); requestAnimationFrame(t); })();`);
  await chrome.key("Enter");
  await delay(2000);
  console.log("\nC. 输入框内按 Enter 提交:", JSON.stringify(await chrome.js(`({ ms: window.__row===null?null:+(window.__row-window.__t0).toFixed(0), rows: document.querySelectorAll("[data-testid=task-row]").length, input: document.querySelector('input[aria-label="视频链接"]').value, active: ${ACTIVE} })`)));
  await delay(4500);

  // ── D. 键盘从输入框走到第一行「查看详情」并回车 ────────────────
  const path = [];
  await chrome.js(`document.querySelector('input[aria-label="视频链接"]').focus()`);
  for (let i = 0; i < 10; i++) {
    await chrome.key("Tab"); await delay(80);
    const a = await chrome.js(ACTIVE);
    path.push(a);
    if (a.includes("查看详情") || a.includes("查看文稿")) break;
  }
  console.log("\nD. 从输入框 Tab 到第一行主操作，共 " + path.length + " 次 Tab:");
  console.log("   ", JSON.stringify(path));
  const before = await chrome.js(`location.pathname`);
  await chrome.key("Enter");
  await delay(2500);
  console.log("   Enter →", await chrome.js(`location.pathname`), "(from " + before + ")");
  await chrome.js(`history.back()`);
  await delay(2000);

  // ── E. 删除后的焦点落点 ──────────────────────────────────────
  await delay(800);
  const del = await chrome.js(`
    (() => {
      const rows = Array.from(document.querySelectorAll("[data-testid=task-row]"));
      const r = rows.find(x => x.dataset.state === "pending") || rows[0];
      const b = r.querySelector("button[class*=iconButton]");
      b.scrollIntoView({block:"center"});
      window.__delRow = r;
      return true;
    })()
  `);
  await delay(400);
  const pt = await chrome.js(`(() => { const b = window.__delRow.querySelector("button[class*=iconButton]"); const r = b.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()`);
  await chrome.clickAt(pt.x, pt.y);
  await delay(500);
  console.log("\nE. 打开行菜单后焦点:", await chrome.js(ACTIVE));
  await chrome.clickText("删除任务");
  await delay(500);
  console.log("   点删除后焦点:", await chrome.js(ACTIVE));
  const rowsBefore = await chrome.js(`document.querySelectorAll("[data-testid=task-row]").length`);
  await chrome.clickText("确认删除？");
  await delay(1800);
  console.log("   确认删除后焦点:", await chrome.js(ACTIVE), "行数", rowsBefore, "→", await chrome.js(`document.querySelectorAll("[data-testid=task-row]").length`));
  await chrome.shot(`${SHOTS}/19-after-delete-focus.png`);

  // ── F. Esc 是否逐层退出（菜单里开重命名 → Esc）────────────────
  const pt2 = await chrome.js(`(() => { const r = document.querySelectorAll("[data-testid=task-row]")[0]; r.scrollIntoView({block:"center"}); const b = r.querySelector("button[class*=iconButton]"); const rc = b.getBoundingClientRect(); return {x:rc.left+rc.width/2, y:rc.top+rc.height/2}; })()`);
  await chrome.clickAt(pt2.x, pt2.y);
  await delay(400);
  await chrome.clickText("重命名");
  await delay(600);
  console.log("\nF. 重命名态焦点:", await chrome.js(ACTIVE), "选中文本:", await chrome.js(`(() => { const i = document.querySelector('input[aria-label="任务名称"]'); return i ? i.selectionEnd - i.selectionStart : null; })()`));
  await chrome.key("Escape");
  await delay(500);
  console.log("   Esc 后:", await chrome.js(ACTIVE), "重命名框还在:", await chrome.js(`!!document.querySelector('input[aria-label="任务名称"]')`));

  console.log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
