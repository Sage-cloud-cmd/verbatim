// J3-I：409 冲突提示 / 生成期间切 tab 的完成通知 / 429 冷却
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const UID = "7c67b7cdc7074de880f99057cdd46e37";
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const A = '[data-pane-role="aside"]';
const setAI = (c, p) => c.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852${p}/v1', model:'mock-gpt'})); 'ok'`);

const chrome = await Chrome.launch({ name: "j3i", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });

  // ── A) 生成期间切走：完成时有没有通知 ──
  await setAI(chrome, "/d7000");
  await chrome.goto(`${BASE}/tasks/seed-mm-chapters`, "load");
  await sleep(1000);
  const clicked = await chrome.js(`(()=>{const b=[...document.querySelectorAll('${A} button')].find(x=>x.textContent.trim()==='生成笔记'); if(b){b.click(); return 'clicked';} return document.querySelector('${A}').innerText.slice(0,80);})()`);
  log("点生成：", clicked);
  await sleep(400);
  await chrome.clickText("问 AI", { within: A });
  const away = [];
  for (const at of [1000, 4000, 8000, 11000]) {
    await sleep(at - (away.at(-1)?.at ?? 0));
    away.push({ at, ...(await chrome.js(`(()=>({
      tab:[...document.querySelectorAll('${A} [role="tab"]')].find(t=>t.getAttribute('aria-selected')==='true').textContent.trim(),
      tabs:[...document.querySelectorAll('${A} [role="tab"]')].map(t=>t.textContent.trim()),
      toasts:[...document.querySelectorAll('[class*="toast" i]')].map(n=>n.innerText.trim())
    }))()`)) });
  }
  log("生成期间在问 AI tab：");
  for (const s of away) log(`  ${s.at}ms tabs=${JSON.stringify(s.tabs)} toasts=${JSON.stringify(s.toasts)}`);
  await chrome.shot(`${OUT}/I-generating-away.png`);
  await chrome.clickText("AI 笔记", { within: A });
  await sleep(1500);
  log("回到笔记：", (await chrome.js(`document.querySelector('${A}').innerText.slice(0,100)`)).replace(/\n/g, " | "));

  // ── B) 409：编辑中，别处改一句转录（抬 content_revision）→ 保存 ──
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, "load");
  await sleep(1200);
  await chrome.clickText("编辑", { within: A });
  await sleep(500);
  await chrome.js(`(()=>{const t=document.querySelector('${A} textarea'); t.focus(); t.setSelectionRange(0,0); return 'ok';})()`);
  await chrome.type(`${A} textarea`, "冲突草稿：这段是我手写的，不能丢。\n");
  const draftLen = await chrome.js(`document.querySelector('${A} textarea').value.length`);
  const bump = await chrome.js(`(async()=>{
    const t=await (await fetch('/api/tasks/seed-mm-rich')).json();
    const res=await fetch('/api/tasks/seed-mm-rich/segments/0',{method:'PATCH',headers:{'content-type':'application/json'},
      body:JSON.stringify({text:'第一句被别处改过了 '+Date.now(), expected_content_revision:t.content_revision})});
    return {status:res.status, body:(await res.text()).slice(0,140)};
  })()`);
  log("\n别处改转录：", JSON.stringify(bump));
  await sleep(300);
  await chrome.key("Enter", 4);
  await sleep(2500);
  const conflict = await chrome.js(`(()=>{
    const pane=document.querySelector('${A}');
    const ta=pane.querySelector('textarea');
    return {stillEditing:Boolean(ta), draftKept: ta? ta.value.slice(0,24) : null, draftLen: ta?ta.value.length:null,
      panel: pane.innerText.slice(0,320),
      toasts:[...document.querySelectorAll('[class*="toast" i]')].map(n=>n.innerText.trim()),
      inlineActions:[...pane.querySelectorAll('button,a')].map(b=>b.textContent.trim()).filter(Boolean).slice(0,10)};
  })()`);
  log("409 后（草稿原长 " + draftLen + "）：", JSON.stringify(conflict, null, 1));
  await chrome.shot(`${OUT}/I-conflict.png`);

  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
