// J4 时间轴：手机冷加载 + 关键动作反馈时延 + 返回列表滚动位置
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, mobileLogin } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const NAV = `
(() => {
  const n=performance.getEntriesByType('navigation')[0];
  const fcp=performance.getEntriesByName('first-contentful-paint')[0];
  const res=performance.getEntriesByType('resource');
  const js=res.filter(r=>/\\.js(\\?|$)/.test(r.name));
  const css=res.filter(r=>/\\.css(\\?|$)/.test(r.name));
  const api=res.filter(r=>/\\/api\\//.test(r.name));
  const sum=(a)=>Math.round(a.reduce((s,r)=>s+(r.transferSize||r.encodedBodySize||0),0)/1024);
  return {
    ttfb: n?Math.round(n.responseStart):null,
    domContentLoaded: n?Math.round(n.domContentLoadedEventEnd):null,
    load: n?Math.round(n.loadEventEnd):null,
    fcp: fcp?Math.round(fcp.startTime):null,
    reqCount: res.length, jsCount: js.length, jsKB: sum(js), cssKB: sum(css),
    apiCalls: api.map(r=>({u:r.name.replace(/^https?:\\/\\/[^/]+/,''), start:Math.round(r.startTime), dur:Math.round(r.duration)})),
  };
})()`;
const CLS = `
(() => new Promise((res)=>{
  let v=0; const po=new PerformanceObserver((l)=>{for(const e of l.getEntries()) if(!e.hadRecentInput) v+=e.value;});
  try{po.observe({type:'layout-shift',buffered:true});}catch{}
  setTimeout(()=>{po.disconnect(); res(Math.round(v*10000)/10000);},2500);
}))`;

const chrome = await Chrome.launch({ name:"j4-time", width:375, height:812 });
try{
  await mobileLogin(chrome,"member-active-2@example.test","probe-pass-12345");

  for (const [name, url, waitSel] of [
    ["工作台 /", `${BASE}/`, `li[class*="task"]`],
    ["详情 /tasks/seed-mm-full", `${BASE}/tasks/seed-mm-full`, `[class*="sentence"]`],
  ]) {
    const t0=Date.now();
    await chrome.goto(url, false);
    let firstPaintAt=null, dataAt=null;
    for(let i=0;i<200;i++){
      if(!firstPaintAt && await chrome.js(`document.body && document.body.innerText.trim().length>0`)) firstPaintAt=Date.now()-t0;
      if(await chrome.js(`!!document.querySelector(${JSON.stringify(waitSel)})`)){ dataAt=Date.now()-t0; break; }
      await sleep(60);
    }
    await sleep(2600);
    log(`\n=== 冷加载 ${name}（375×812，触屏）===`);
    log(`  CDP 计时：导航发出 → 首次有文字 ${firstPaintAt}ms → 数据渲染完成 ${dataAt}ms`);
    log("  performance:", JSON.stringify(await chrome.js(NAV)));
    log("  CLS(2.5s):", await chrome.js(CLS));
  }

  // 返回列表滚动位置
  log("\n=== 工作台 → 详情 → 返回，列表滚动位置 ===");
  await chrome.goto(`${BASE}/`, `li[class*="task"]`); await sleep(1200);
  await chrome.swipe({x:187,y:700},{x:187,y:200},{steps:14,pauseMs:12}); await sleep(500);
  await chrome.swipe({x:187,y:700},{x:187,y:200},{steps:14,pauseMs:12}); await sleep(600);
  const y0 = await chrome.js(`Math.round(scrollY)`);
  log("  列表滚到 scrollY =", y0);
  const link = await chrome.js(`(()=>{const a=[...document.querySelectorAll('a[href*="/tasks/"]')].find(x=>{const r=x.getBoundingClientRect(); return r.top>200&&r.bottom<700;}); if(!a) return null; const r=a.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),href:a.getAttribute('href')};})()`);
  log("  点开:", JSON.stringify(link));
  const tNav=Date.now();
  await chrome.tap(link.x, link.y);
  let navAt=null;
  for(let i=0;i<200;i++){ const p=await chrome.js(`location.pathname`); if(p!==('/')){ navAt=Date.now()-tNav; break;} await sleep(40); }
  log(`  按下 → URL 变化 ${navAt}ms`);
  for(let i=0;i<200;i++){ if(await chrome.js(`!!document.querySelector('[class*="sentence"]')`)) break; await sleep(60); }
  log(`  按下 → 详情内容可读 ${Date.now()-tNav}ms`);
  await chrome.js(`history.back()`); await sleep(2500);
  log("  返回后 scrollY =", await chrome.js(`Math.round(scrollY)`), " (期望 ≈", y0, ")");
  log("  返回后列表是否已渲染:", await chrome.js(`!!document.querySelector('li[class*="task"]')`));
  await chrome.shot(`${SHOTS}/90-wb-375-after-back.png`);

  // 关键动作反馈：点句子 → 高亮
  await chrome.goto(`${BASE}/tasks/seed-mm-full`, false);
  for(let i=0;i<200;i++){ if(await chrome.js(`!!document.querySelector('[class*="sentence"]')`)) break; await sleep(60); }
  await sleep(1500);
  const sent = await chrome.js(`(()=>{const s=[...document.querySelectorAll('[class*="sentence"]')].find(x=>{const r=x.getBoundingClientRect(); return r.top>620&&r.bottom<800;}); if(!s) return null; const r=s.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  if(sent){
    await chrome.js(`window.__t=performance.now(); window.__hit=null;
      new MutationObserver((ms)=>{ for(const m of ms){ if(m.attributeName==='data-cursor'||m.attributeName==='data-active'){ if(window.__hit===null) window.__hit=Math.round(performance.now()-window.__t); } } })
        .observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-cursor','data-active']});`);
    await chrome.tap(sent.x, sent.y); await sleep(900);
    log("\n=== 点句子 → data-cursor/active 出现 ===", await chrome.js(`window.__hit`), "ms");
  }
  // 切 pane 的反馈
  await chrome.js(`window.__t2=performance.now(); window.__hit2=null;
    new MutationObserver(()=>{ if(window.__hit2===null) window.__hit2=Math.round(performance.now()-window.__t2); })
      .observe(document.querySelector('[class*="workspace"]'),{attributes:true,attributeFilter:['data-pane']});`);
  const sw = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/AI 工作区/.test(x.textContent||'')); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  await chrome.tap(sw.x,sw.y); await sleep(700);
  log("=== 点「AI 工作区」→ data-pane 变化 ===", await chrome.js(`window.__hit2`), "ms");
} finally { await chrome.close(); }
