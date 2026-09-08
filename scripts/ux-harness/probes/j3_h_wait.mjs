// J3-H：长等待的问答等待态 / 生成中切 tab / 409 冲突 / 429 冷却
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const UID = "7c67b7cdc7074de880f99057cdd46e37";
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const A = '[data-pane-role="aside"]';
const setAI = (c, p) => c.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852${p}/v1', model:'mock-gpt'})); 'ok'`);

const chrome = await Chrome.launch({ name: "j3h", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await setAI(chrome, "/d14000");
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, "load");
  await sleep(900);
  await chrome.clickText("问 AI", { within: A });
  await sleep(600);

  // 干净的长等待：直接点 starter 或输入后 Enter（无 IME 干扰）
  await chrome.js(`document.querySelector('${A} textarea').focus(); 'ok'`);
  await chrome.type(`${A} textarea`, "长等待时界面会怎样？");
  await sleep(150);
  await chrome.js(`window.__w0=performance.now(); 'ok'`);
  await chrome.key("Enter");
  const snaps = [];
  let last = 0;
  for (const at of [150, 1500, 4000, 8000, 12000, 15500]) {
    await sleep(at - last); last = at;
    snaps.push(await chrome.js(`(()=>{
      const pane=document.querySelector('${A}');
      const l=pane.querySelector('[role="log"]');
      const arts=[...l.querySelectorAll('article')];
      const tail=arts.slice(-2).map(a=>a.innerText.replace(/\\s+/g,' ').slice(0,90));
      return {at:Math.round(performance.now()-window.__w0), tail,
        composerBtn:[...pane.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(t=>/发送|回答|取消|停止/.test(t)),
        textareaDisabled: pane.querySelector('textarea').disabled};
    })()`));
  }
  log("== 14 秒等待期间（问答）==");
  for (const s of snaps) log(`${s.at}ms btn=${JSON.stringify(s.composerBtn)} disabled=${s.textareaDisabled} | ${JSON.stringify(s.tail)}`);
  await chrome.shot(`${OUT}/H-long-wait.png`);
  await chrome.js(`(async()=>{const l=document.querySelector('${A} [role="log"]');
    for(let i=0;i<250;i++){ if(l.innerText.includes('mock_ai')) return 'ok'; await new Promise(r=>setTimeout(r,80));} return 'timeout';})()`);

  // ── 生成笔记中切走 tab：完成时有没有提示 ──
  await setAI(chrome, "/d6000");
  await chrome.goto(`${BASE}/tasks/seed-mm-chapters`, "load");
  await sleep(900);
  const hasEmpty = await chrome.js(`document.querySelector('${A}').innerText.includes('还没有 AI 笔记')`);
  log("\nchapters 是否空笔记：", hasEmpty);
  if (!hasEmpty) {
    // 用「重新生成」触发
    log("（已有笔记，改用重新生成）");
  }
  await chrome.js(`(()=>{const b=[...document.querySelectorAll('${A} button')].find(x=>x.textContent.trim()==='生成笔记'); if(b){b.click(); return 'clicked';} return 'no-button';})()`);
  await sleep(400);
  await chrome.clickText("问 AI", { within: A });
  await sleep(8000);
  const whileAway = await chrome.js(`(()=>({
    tab:[...document.querySelectorAll('${A} [role="tab"]')].find(t=>t.getAttribute('aria-selected')==='true').textContent.trim(),
    toasts:[...document.querySelectorAll('[class*="toast" i]')].map(n=>n.innerText.trim()),
    tabBadge:[...document.querySelectorAll('${A} [role="tab"]')].map(t=>t.textContent.trim())
  }))()`);
  log("生成期间切到问 AI，8 秒后：", JSON.stringify(whileAway));
  await chrome.shot(`${OUT}/H-generating-away.png`);
  await chrome.clickText("AI 笔记", { within: A });
  await sleep(1500);
  log("回到笔记 tab：", JSON.stringify(await chrome.js(`document.querySelector('${A}').innerText.slice(0,140)`)));

  // ── 409 冲突：进编辑 → 后台改 content_revision → 保存 ──
  await setAI(chrome, "/d1000");
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, "load");
  await sleep(1000);
  await chrome.clickText("编辑", { within: A });
  await sleep(500);
  await chrome.js(`(()=>{const t=document.querySelector('${A} textarea'); t.focus(); t.setSelectionRange(0,0); return 'ok';})()`);
  await chrome.type(`${A} textarea`, "冲突测试行\n");
  // 用 fetch 在别处改一次笔记，抬高 content_revision
  const bump = await chrome.js(`(async()=>{
    const r=await fetch('/api/tasks/seed-mm-rich');
    const t=await r.json();
    const res=await fetch('/api/tasks/seed-mm-rich/summary',{method:'PATCH',headers:{'content-type':'application/json'},
      body:JSON.stringify({summary_md:(t.summary_md||'')+String.fromCharCode(10)+'别处改过', expected_content_revision:t.content_revision, mindmap_source_signature:t.mindmap_source_signature})});
    return {status:res.status, body:(await res.text()).slice(0,120)};
  })()`);
  log("\n别处改笔记：", JSON.stringify(bump));
  chrome.reset_requests();
  await chrome.key("Enter", 4);
  await sleep(2000);
  const conflict = await chrome.js(`(()=>{
    const pane=document.querySelector('${A}');
    return {stillEditing:Boolean(pane.querySelector('textarea')),
      inline: pane.innerText.slice(0,400),
      toasts:[...document.querySelectorAll('[class*="toast" i]')].map(n=>n.innerText.trim()),
      buttons:[...pane.querySelectorAll('button')].map(b=>b.textContent.trim())};
  })()`);
  log("409 后：", JSON.stringify(conflict, null, 1));
  await chrome.shot(`${OUT}/H-conflict.png`);

  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
