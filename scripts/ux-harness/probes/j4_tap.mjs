// 全局：tap-highlight / user-select / touch-action 逐元素抽查（工作台 + 详情）
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, mobileLogin } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const SCAN = `
(() => {
  const sel='button,a[href],[role="button"],[role="tab"],[role="menuitem"],[role="option"],li,p';
  const out={}; const bad=[];
  for (const el of document.querySelectorAll(sel)) {
    const r=el.getBoundingClientRect(); if(!r.width||!r.height) continue;
    const cs=getComputedStyle(el);
    const th=cs.webkitTapHighlightColor;
    const key=el.tagName.toLowerCase()+'.'+((typeof el.className==='string'?el.className:'').split(' ')[0]||'-');
    if(!out[key]) out[key]={tap:th,us:cs.webkitUserSelect||cs.userSelect,ta:cs.touchAction,n:0,sample:(el.getAttribute('aria-label')||el.textContent||'').trim().slice(0,20)};
    out[key].n++;
    if(!/transparent|rgba\\(0, 0, 0, 0\\)/.test(th)) bad.push(key);
  }
  return {byKey:out, opaqueHighlightKinds:[...new Set(bad)]};
})()`;
const chrome = await Chrome.launch({ name:"j4-tap", width:375, height:812 });
try{
  await mobileLogin(chrome,"member-active-2@example.test","probe-pass-12345");
  await chrome.goto(`${BASE}/`,"main"); await sleep(900);
  const wb=await chrome.js(SCAN);
  log("=== 工作台：非透明 tap highlight 的元素类型 ===");
  log(JSON.stringify(wb.opaqueHighlightKinds,null,1));
  log("=== 工作台：逐类明细 ===");
  for(const [k,v] of Object.entries(wb.byKey)) log(`  ${k} n=${v.n} tap=${v.tap} us=${v.us} ta=${v.ta} "${v.sample}"`);
  // 找一个 success 任务 id
  const id=await chrome.js(`(()=>{const a=[...document.querySelectorAll('a[href*="/tasks/"]')].find(x=>/查看文稿/.test(x.textContent)); return a?a.getAttribute('href'):null;})()`);
  log("detail href:", id);
  await chrome.goto(`${BASE}${id}`, "main"); await sleep(2000);
  const dt=await chrome.js(SCAN);
  log("=== 详情页：非透明 tap highlight 的元素类型 ===");
  log(JSON.stringify(dt.opaqueHighlightKinds,null,1));
  log("=== 详情页：逐类明细（前 40）===");
  let i=0; for(const [k,v] of Object.entries(dt.byKey)){ if(i++>40) break; log(`  ${k} n=${v.n} tap=${v.tap} us=${v.us} ta=${v.ta} "${v.sample}"`); }
} finally { await chrome.close(); }
