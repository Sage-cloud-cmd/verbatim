// J4-4c 导图平移 + 滚动陷阱 + 问 AI 输入 + 笔记操作
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, mobileLogin } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const ws = `document.querySelector('[class*="workspace"]')`;
const CV = `document.querySelector('[class*="canvas"]')`;
async function tapBtn(chrome, re){
  const p=await chrome.js(`(()=>{const b=[...document.querySelectorAll('button,[role="tab"]')].find(x=>${re}.test((x.textContent||'').trim())&&x.getBoundingClientRect().width>0); if(!b) return null; const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  if(!p) throw new Error("找不到 "+re); await chrome.tap(p.x,p.y); return p;
}
const cardPos = `(()=>{const c=[...document.querySelectorAll('[class*="card"]')].filter(x=>x.getBoundingClientRect().width>0)[0]; if(!c) return null; const r=c.getBoundingClientRect(); return {x:Math.round(r.left),y:Math.round(r.top)};})()`;

const chrome = await Chrome.launch({ name:"j4-mm2", width:375, height:812 });
try{
  await mobileLogin(chrome,"member-active-2@example.test","probe-pass-12345");
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, false);
  for(let i=0;i<120;i++){ if(await chrome.js(`!!document.querySelector('[class*="sentence"]')`)) break; await sleep(150); }
  await sleep(1500);
  await tapBtn(chrome,"/AI 工作区/"); await sleep(700);
  await chrome.js(`${ws}.scrollTop=0`); await sleep(300);
  await tapBtn(chrome,"/思维导图/"); await sleep(2200);
  await chrome.js(`${ws}.scrollTop=0`); await sleep(400);

  const cv = await chrome.js(`(()=>{const c=${CV}; const r=c.getBoundingClientRect(); return {top:Math.round(r.top),bottom:Math.round(r.bottom),h:Math.round(r.height)};})()`);
  const gy = Math.round(Math.max(cv.top,0) + Math.min(cv.bottom,812)/2 - Math.max(cv.top,0)/2);
  log("canvas:", JSON.stringify(cv), "手势 y:", gy);

  log("\n=== 单指平移（画布内）===");
  const p0 = await chrome.js(cardPos);
  const ws0 = await chrome.js(`Math.round(${ws}.scrollTop)`);
  await chrome.swipe({x:110,y:gy+60},{x:280,y:gy-60},{steps:14,pauseMs:16}); await sleep(500);
  const p1 = await chrome.js(cardPos);
  const ws1 = await chrome.js(`Math.round(${ws}.scrollTop)`);
  log(`卡片位移 ${JSON.stringify(p0)} -> ${JSON.stringify(p1)}  dx=${p1.x-p0.x} dy=${p1.y-p0.y}`);
  log(`同时容器滚动 ${ws0} -> ${ws1}（滚动陷阱：画布吞掉了纵向滑动？ ${ws0===ws1 ? "是" : "否"}）`);
  await chrome.shot(`${SHOTS}/57-mm-375-pan2.png`);

  log("\n=== 滚动陷阱：画布外滑动能否滚容器 ===");
  const wsA = await chrome.js(`Math.round(${ws}.scrollTop)`);
  await chrome.swipe({x:187,y:300},{x:187,y:150},{steps:12,pauseMs:14}); await sleep(500);
  const wsB = await chrome.js(`Math.round(${ws}.scrollTop)`);
  log(`工具条区域滑动 ${wsA} -> ${wsB}`);
  log("可滚动余量:", JSON.stringify(await chrome.js(`({clientH:${ws}.clientHeight, scrollH:${ws}.scrollHeight, max:${ws}.scrollHeight-${ws}.clientHeight})`)));

  // --- 问 AI ---
  await chrome.js(`${ws}.scrollTop=0`); await sleep(300);
  await tapBtn(chrome,"/问 AI/"); await sleep(900);
  log("\n=== 问 AI 面板 375 ===");
  log(JSON.stringify(await chrome.js(`
    (()=>{const ta=document.querySelector('textarea'); const r=ta?ta.getBoundingClientRect():null;
      const btns=[...document.querySelectorAll('button')].filter(b=>{const q=b.getBoundingClientRect(); return q.width>0&&q.top>300;}).map(b=>{const q=b.getBoundingClientRect();return{t:(b.getAttribute('aria-label')||b.textContent||'').trim().slice(0,12),w:Math.round(q.width),h:Math.round(q.height),x:Math.round(q.left),y:Math.round(q.top),small:q.width<44||q.height<44}});
      const cs=ta?getComputedStyle(ta):null;
      const wrap=ta?ta.closest('[class*="composer"]'):null; const wr=wrap?wrap.getBoundingClientRect():null;
      const wcs=wrap?getComputedStyle(wrap):null;
      return {textarea: r?{top:Math.round(r.top),bottom:Math.round(r.bottom),h:Math.round(r.height),w:Math.round(r.width),fs:cs.fontSize,rows:ta.rows}:null,
        composerPos: wcs?wcs.position:null, composerBox: wr?{top:Math.round(wr.top),h:Math.round(wr.height)}:null,
        innerHeight, wsScroll:Math.round(${ws}.scrollTop), wsScrollH:${ws}.scrollHeight, wsClientH:${ws}.clientHeight, buttons:btns};})()`), null, 1));
  await chrome.shot(`${SHOTS}/58-ask-375.png`);
  // 输入后 textarea 增高？
  if(await chrome.js(`!!document.querySelector('textarea')`)){
    await chrome.type('textarea', "这条视频讲了什么？请用三句话概括，并给出对应的时间点。再补充一句它没讲的。");
    await sleep(500);
    log("输入后:", JSON.stringify(await chrome.js(`
      (()=>{const ta=document.querySelector('textarea'); const r=ta.getBoundingClientRect();
        const send=[...document.querySelectorAll('button')].filter(b=>b.getBoundingClientRect().width>0&&/发送|提交|问/.test(b.textContent||'')).map(b=>{const q=b.getBoundingClientRect();return{t:b.textContent.trim().slice(0,8),y:Math.round(q.top),bottom:Math.round(q.bottom),inView:q.bottom<=innerHeight,w:Math.round(q.width),h:Math.round(q.height)}});
        return {taH:Math.round(r.height), taTop:Math.round(r.top), taBottom:Math.round(r.bottom), taInView:r.bottom<=innerHeight, innerHeight, send};})()`)));
    await chrome.shot(`${SHOTS}/59-ask-375-typed.png`);
    // 键盘态：把输入框滚进视口（浏览器真机行为）后再看发送键
    await chrome.viewport(375,512,true,true); await sleep(300);
    await chrome.js(`document.querySelector('textarea').scrollIntoView({block:'center'})`); await sleep(400);
    log("软键盘 512 + scrollIntoView:", JSON.stringify(await chrome.js(`
      (()=>{const ta=document.querySelector('textarea'); const r=ta.getBoundingClientRect();
        const send=[...document.querySelectorAll('button')].filter(b=>b.getBoundingClientRect().width>0&&/发送|提交/.test(b.textContent||'')).map(b=>{const q=b.getBoundingClientRect();return{t:b.textContent.trim().slice(0,8),bottom:Math.round(q.bottom),inView:q.bottom<=innerHeight}});
        return {taTop:Math.round(r.top),taBottom:Math.round(r.bottom),taInView:r.bottom<=innerHeight,innerHeight,send};})()`)));
    await chrome.shot(`${SHOTS}/60-ask-375-keyboard.png`);
    await chrome.viewport(375,812,true,true); await sleep(300);
  }
  log("\n=== console errors ===", JSON.stringify(chrome.console_errors().slice(0,5)));
} finally { await chrome.close(); }
