// J4-3b 详情页：切栏滚动位置 bug / 版面预算 / 跟随滚动 / 横屏 / 390 / 360
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, mobileLogin } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const TASK="seed-mm-full";

const BUDGET = `
(() => {
  const ws=document.querySelector('[class*="workspace"]');
  const header=document.querySelector('header');
  const media=document.querySelector('video,iframe,audio');
  const firstText=[...document.querySelectorAll('[class*="sentence"],[class*="paragraph"] p, p')].find(e=>e.getBoundingClientRect().height>0);
  const panelHead=document.querySelector('[class*="panelHead"],[class*="PanelHead"]');
  const tools=document.querySelector('[class*="tools"],[class*="Tools"]');
  const r=(e)=>e?{top:Math.round(e.getBoundingClientRect().top),h:Math.round(e.getBoundingClientRect().height)}:null;
  return {
    innerWidth, innerHeight,
    header:r(header), media:r(media), panelHead:r(panelHead), tools:r(tools),
    firstText: firstText? {top:Math.round(firstText.getBoundingClientRect().top), txt:firstText.textContent.trim().slice(0,16)}:null,
    wsScroller: ws? {clientH:ws.clientHeight, scrollH:ws.scrollHeight, scrollTop:Math.round(ws.scrollTop), ov:getComputedStyle(ws).overflowY}:null,
    paneScrollers: [...document.querySelectorAll('[data-pane-role]')].map(p=>({role:p.dataset.paneRole, ov:getComputedStyle(p).overflowY, clientH:p.clientHeight, scrollH:p.scrollHeight, scrollTop:p.scrollTop, display:getComputedStyle(p).display})),
  };
})()`;

const chrome = await Chrome.launch({ name:"j4-detail2", width:375, height:812 });
try{
  await mobileLogin(chrome,"member-active-2@example.test","probe-pass-12345");
  await chrome.goto(`${BASE}/tasks/${TASK}`, false);
  for(let i=0;i<120;i++){ if(await chrome.js(`!!document.querySelector('[class*="sentence"]')`)) break; await sleep(150); }
  await sleep(2000);

  log("=== 版面预算 375x812（转录栏，未滚动）===");
  log(JSON.stringify(await chrome.js(BUDGET), null, 1));

  // --- 切栏滚动位置 bug ---
  log("\n=== 切栏滚动位置试验 ===");
  const ws = `document.querySelector('[class*="workspace"]')`;
  log("A 初始 scrollTop:", await chrome.js(`${ws}.scrollTop`));
  await chrome.swipe({x:187,y:700},{x:187,y:250},{steps:14,pauseMs:12}); await sleep(500);
  await chrome.swipe({x:187,y:700},{x:187,y:250},{steps:14,pauseMs:12}); await sleep(600);
  const s1 = await chrome.js(`${ws}.scrollTop`);
  log("B 读转录滚到:", Math.round(s1));
  const tapAside = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/AI 工作区/.test(x.textContent||'')); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  await chrome.tap(tapAside.x, tapAside.y); await sleep(700);
  log("C 切到 AI 后 scrollTop:", Math.round(await chrome.js(`${ws}.scrollTop`)));
  log("   AI 面板头/tab 位置:", JSON.stringify(await chrome.js(`
    (()=>{const t=[...document.querySelectorAll('[role="tab"]')].find(x=>/AI 笔记/.test(x.textContent||''));
      const h=[...document.querySelectorAll('*')].find(e=>e.textContent.trim()==='AI 工作区');
      const rr=(e)=>e?{top:Math.round(e.getBoundingClientRect().top),h:Math.round(e.getBoundingClientRect().height),inView:e.getBoundingClientRect().top>=0}:null;
      return {tab:rr(t), head:rr(h), innerHeight};})()`)));
  await chrome.shot(`${SHOTS}/33-detail-375-aside-scrolljump.png`);
  const tapT = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/视频与转录/.test(x.textContent||'')); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  await chrome.tap(tapT.x, tapT.y); await sleep(700);
  log("D 切回转录后 scrollTop:", Math.round(await chrome.js(`${ws}.scrollTop`)), " (期望 ≈", Math.round(s1), ")");
  await chrome.shot(`${SHOTS}/34-detail-375-back-transcript.png`);

  // --- 跟随滚动 vs 手指滚动 ---
  log("\n=== 转录跟随（follow）开关与手指滚动的关系 ===");
  log(JSON.stringify(await chrome.js(`
    (()=>{const b=[...document.querySelectorAll('button,[role="switch"],[role="checkbox"]')].filter(x=>/跟随|同步|自动滚/.test((x.getAttribute('aria-label')||x.textContent||'')));
      return b.map(x=>({t:(x.getAttribute('aria-label')||x.textContent||'').trim().slice(0,20),pressed:x.getAttribute('aria-pressed')||x.getAttribute('aria-checked'),w:Math.round(x.getBoundingClientRect().width),h:Math.round(x.getBoundingClientRect().height)}));})()`)));

  // --- 顶栏是否粘住 ---
  log("\n=== 顶栏 sticky/fixed ===", JSON.stringify(await chrome.js(`
    (()=>{const h=document.querySelector('header'); const cs=getComputedStyle(h); const r=h.getBoundingClientRect();
      return {pos:cs.position, top:Math.round(r.top), h:Math.round(r.height), z:cs.zIndex};})()`)));

  // --- 横屏 812x375 ---
  await chrome.viewport(812, 375, true, true); await sleep(900);
  log("\n=== 横屏 812x375 ===");
  log(JSON.stringify(await chrome.js(BUDGET), null, 1));
  log("单栏还是双栏:", await chrome.js(`(()=>{const w=document.querySelector('[class*="workspace"]'); return getComputedStyle(w).gridTemplateColumns;})()`));
  await chrome.shot(`${SHOTS}/35-detail-landscape-812x375.png`);

  // --- 390x844 / 360x780 ---
  for (const [w,h] of [[390,844],[360,780]]) {
    await chrome.viewport(w,h,true,true); await sleep(800);
    log(`\n=== ${w}x${h} ===`);
    log(JSON.stringify(await chrome.js(`
      (()=>{const de=document.documentElement;
        const tabs=[...document.querySelectorAll('[role="tab"]')].map(t=>{const r=t.getBoundingClientRect();return{t:t.textContent.trim(),x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height)}});
        const sw=[...document.querySelectorAll('button')].filter(b=>/视频与转录|AI 工作区/.test(b.textContent||'')).map(b=>{const r=b.getBoundingClientRect();return{t:b.textContent.trim(),x:Math.round(r.left),w:Math.round(r.width),h:Math.round(r.height),y:Math.round(r.top)}});
        return {hOverflow: de.scrollWidth>innerWidth, scrollWidth:de.scrollWidth, innerWidth, header:Math.round(document.querySelector('header').getBoundingClientRect().height), tabs, sw};})()`), null, 1));
    await chrome.shot(`${SHOTS}/36-detail-${w}x${h}.png`);
  }

  // --- prefers-reduced-motion ---
  await chrome.viewport(375,812,true,true);
  await chrome.emulate_media([{name:"prefers-reduced-motion",value:"reduce"}]);
  await chrome.goto(`${BASE}/tasks/${TASK}`, false);
  for(let i=0;i<120;i++){ if(await chrome.js(`!!document.querySelector('[class*="sentence"]')`)) break; await sleep(150); }
  await sleep(1500);
  const rm = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/AI 工作区/.test(x.textContent||'')); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  await chrome.tap(rm.x, rm.y); await sleep(600);
  log("\n=== reduced-motion 下切栏 ===", await chrome.js(`(()=>{const w=document.querySelector('[class*="workspace"]'); return w.getAttribute('data-pane');})()`));
  await chrome.shot(`${SHOTS}/37-detail-375-reduced-motion.png`);
  log("=== console errors ===", JSON.stringify(chrome.console_errors().slice(0,6)));
} finally { await chrome.close(); }
