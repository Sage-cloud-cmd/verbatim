// J3-K：AI 工作区里所有 transition/animation 的实测时长（>200ms 全列）
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const UID = "7c67b7cdc7074de880f99057cdd46e37";
const A = '[data-pane-role="aside"]';
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const scan = `(()=>{
  const out=[];
  const seen=new Set();
  const root=document.querySelector('${A}')||document.body;
  const nodes=[root, ...root.querySelectorAll('*')];
  for(const el of nodes){
    const cs=getComputedStyle(el);
    const tdur=(cs.transitionDuration||'0s').split(',').map(s=>parseFloat(s)*1000);
    const tprop=(cs.transitionProperty||'').split(',').map(s=>s.trim());
    const adur=(cs.animationDuration||'0s').split(',').map(s=>parseFloat(s)*1000);
    const aname=(cs.animationName||'none').split(',').map(s=>s.trim());
    const tag=el.tagName.toLowerCase()+'.'+String(el.className||'').split(' ').slice(0,2).join('.');
    tdur.forEach((d,i)=>{ if(d>0){ const k=tag+'|t|'+tprop[i]+'|'+d; if(!seen.has(k)){seen.add(k); out.push({el:tag, kind:'transition', what:tprop[i], ms:Math.round(d)});} }});
    adur.forEach((d,i)=>{ if(d>0 && aname[i]!=='none'){ const k=tag+'|a|'+aname[i]+'|'+d; if(!seen.has(k)){seen.add(k); out.push({el:tag, kind:'animation', what:aname[i], ms:Math.round(d), iter:cs.animationIterationCount});} }});
  }
  return out.sort((a,b)=>b.ms-a.ms);
})()`;

const chrome = await Chrome.launch({ name: "j3k", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852/d8000/v1', model:'mock-gpt'})); 'ok'`);
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, "load");
  await sleep(1200);
  for (const tab of ["AI 笔记", "问 AI", "思维导图"]) {
    await chrome.clickText(tab, { within: A });
    await sleep(800);
    const r = await chrome.js(scan);
    log(`\n== ${tab} ==`);
    for (const x of r) log(`  ${x.ms}ms  ${x.kind}  ${x.what}  ${x.iter ? '×' + x.iter + '  ' : ''}${x.el}`);
  }
  // 等待态（问答 pending 气泡）
  await chrome.clickText("问 AI", { within: A });
  await sleep(500);
  await chrome.js(`document.querySelector('${A} textarea').focus(); 'ok'`);
  await chrome.type(`${A} textarea`, "动效采样");
  await sleep(150);
  await chrome.key("Enter");
  await sleep(700);
  log("\n== 问答等待态 ==");
  for (const x of await chrome.js(scan)) log(`  ${x.ms}ms  ${x.kind}  ${x.what}  ${x.iter ? '×' + x.iter + '  ' : ''}${x.el}`);
  await chrome.shot(`${OUT}/K-pending.png`);

  // 笔记生成中（同步）等待态
  await chrome.goto(`${BASE}/tasks/seed-mm-chapters`, "load");
  await sleep(1000);
  const has = await chrome.js(`Boolean([...document.querySelectorAll('${A} button')].find(x=>x.textContent.trim()==='生成笔记'))`);
  if (has) {
    await chrome.js(`(()=>{[...document.querySelectorAll('${A} button')].find(x=>x.textContent.trim()==='生成笔记').click(); return 'ok';})()`);
    await sleep(700);
    log("\n== 笔记同步生成等待态 ==");
    for (const x of await chrome.js(scan)) log(`  ${x.ms}ms  ${x.kind}  ${x.what}  ${x.iter ? '×' + x.iter + '  ' : ''}${x.el}`);
    await chrome.shot(`${OUT}/K-notes-pending.png`);
  } else { log("\n（chapters 已有笔记，跳过生成等待态采样）"); }
} finally { await chrome.close(); }
