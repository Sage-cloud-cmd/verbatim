// J3-G：tab 切换 / 刷新 后的状态保留
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const UID = "7c67b7cdc7074de880f99057cdd46e37";
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const A = '[data-pane-role="aside"]';

const chrome = await Chrome.launch({ name: "j3g", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852/d1000/v1', model:'mock-gpt'})); 'ok'`);
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, "load");
  await sleep(900);

  // ── 1) 导图：调缩放 + 收起 + 只看标题 → 切走 → 回来 ──
  await chrome.clickText("思维导图", { within: A });
  await sleep(900);
  const setup = await chrome.js(`(async()=>{
    const pane=document.querySelector('${A}');
    const plus=[...pane.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='放大');
    plus.click(); plus.click(); plus.click();
    [...pane.querySelectorAll('button')].find(b=>b.textContent.trim()==='只看标题').click();
    await new Promise(r=>setTimeout(r,300));
    const card=[...pane.querySelectorAll('[data-node-id]')].filter(c=>c.dataset.type!=='root')
      .map(c=>c.querySelector('button[aria-label^="收起"]')).find(Boolean);
    if(card) card.click();
    await new Promise(r=>setTimeout(r,300));
    return {zoom:pane.querySelector('[class*="zoom"]').textContent, nodes:pane.querySelectorAll('[data-node-id]').length,
      density:[...pane.querySelectorAll('button')].filter(b=>['完整','只看标题'].includes(b.textContent.trim())).map(b=>[b.textContent.trim(),b.getAttribute('aria-pressed')])};
  })()`);
  log("导图设置后：", JSON.stringify(setup));
  await chrome.clickText("AI 笔记", { within: A });
  await sleep(400);
  await chrome.clickText("思维导图", { within: A });
  await sleep(1000);
  const backTab = await chrome.js(`(()=>{const pane=document.querySelector('${A}');
    return {zoom:pane.querySelector('[class*="zoom"]').textContent, nodes:pane.querySelectorAll('[data-node-id]').length,
      density:[...pane.querySelectorAll('button')].filter(b=>['完整','只看标题'].includes(b.textContent.trim())).map(b=>[b.textContent.trim(),b.getAttribute('aria-pressed')])};})()`);
  log("切 tab 回来后：", JSON.stringify(backTab));

  // ── 2) 问答草稿：打一半 → 切 tab → 回来 ──
  await chrome.clickText("问 AI", { within: A });
  await sleep(500);
  await chrome.js(`document.querySelector('${A} textarea').focus(); 'ok'`);
  await chrome.type(`${A} textarea`, "这是一段写到一半的问题");
  const draft1 = await chrome.js(`document.querySelector('${A} textarea').value`);
  await chrome.clickText("思维导图", { within: A });
  await sleep(400);
  await chrome.clickText("问 AI", { within: A });
  await sleep(600);
  const draft2 = await chrome.js(`document.querySelector('${A} textarea').value`);
  log("\n问答草稿：切走前=", JSON.stringify(draft1), " 回来后=", JSON.stringify(draft2));

  // ── 3) 笔记编辑中 → 切 tab → 回来 ──
  await chrome.clickText("AI 笔记", { within: A });
  await sleep(600);
  const hasEdit = await chrome.js(`Boolean([...document.querySelectorAll('${A} button')].find(b=>b.textContent.trim()==='编辑'))`);
  if (hasEdit) {
    await chrome.clickText("编辑", { within: A });
    await sleep(400);
    await chrome.js(`(()=>{const t=document.querySelector('${A} textarea'); t.focus(); t.setSelectionRange(0,0); return 'ok';})()`);
    await chrome.type(`${A} textarea`, "未保存的草稿行\n");
    const before = await chrome.js(`document.querySelector('${A} textarea').value.slice(0,30)`);
    await chrome.clickText("问 AI", { within: A });
    await sleep(400);
    await chrome.clickText("AI 笔记", { within: A });
    await sleep(600);
    const after = await chrome.js(`(()=>{const t=document.querySelector('${A} textarea'); return {editing:Boolean(t), head:t?t.value.slice(0,30):null, panel:document.querySelector('${A}').innerText.slice(0,90)};})()`);
    log("\n笔记编辑草稿：切走前=", JSON.stringify(before), " 回来后=", JSON.stringify(after));
  } else {
    log("\n笔记编辑：没有笔记，跳过");
  }

  // ── 4) 刷新：tab / 草稿 / 导图 / 问答历史 ──
  await chrome.clickText("思维导图", { within: A });
  await sleep(800);
  await chrome.js(`(()=>{const p=document.querySelector('${A}');[...p.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='放大').click();return 'ok';})()`);
  const beforeReload = await chrome.js(`(()=>{const pane=document.querySelector('${A}');
    return {tab:[...pane.querySelectorAll('[role="tab"]')].find(t=>t.getAttribute('aria-selected')==='true').textContent.trim(),
      zoom:pane.querySelector('[class*="zoom"]')?.textContent};})()`);
  log("\n刷新前：", JSON.stringify(beforeReload));
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, "load");
  await sleep(1200);
  const afterReload = await chrome.js(`(()=>{const pane=document.querySelector('${A}');
    return {tab:[...pane.querySelectorAll('[role="tab"]')].find(t=>t.getAttribute('aria-selected')==='true').textContent.trim(),
      zoom:pane.querySelector('[class*="zoom"]')?.textContent, text:pane.innerText.slice(0,80)};})()`);
  log("刷新后：", JSON.stringify(afterReload));

  // 问答历史是否还在
  await chrome.clickText("问 AI", { within: A });
  await sleep(900);
  const chatAfter = await chrome.js(`(()=>{const l=document.querySelector('${A} [role="log"]');
    return {turns:l.querySelectorAll('article').length, head:l.innerText.slice(0,60)};})()`);
  log("刷新后问答历史：", JSON.stringify(chatAfter));

  // ── 5) 后台生成中切 tab，完成时有没有通知 ──
  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
