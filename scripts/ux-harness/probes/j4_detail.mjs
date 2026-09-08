// J4-3 详情页单栏。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, TARGETS_JS, GLOBAL_JS, fmtTargets, mobileLogin } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const TASK = process.argv[2] || "seed-mm-full";

const chrome = await Chrome.launch({ name:"j4-detail", width:375, height:812 });
try{
  await mobileLogin(chrome,"member-active-2@example.test","probe-pass-12345");
  const t0 = Date.now();
  await chrome.goto(`${BASE}/tasks/${TASK}`, false);
  // 等转录正文出现
  let ready=false;
  for(let i=0;i<120;i++){
    ready = await chrome.js(`!!document.querySelector('[class*="segment"],[class*="paragraph"],[data-pane-role]')`);
    if(ready) break; await sleep(150);
  }
  log(`详情页可用 ${Date.now()-t0}ms ready=${ready}`);
  await sleep(2500);

  log("=== 全局 375x812 详情 ===");
  log(JSON.stringify(await chrome.js(GLOBAL_JS), null, 1));
  await chrome.shot(`${SHOTS}/30-detail-375-transcript.png`);

  log("=== 命中框 ===");
  log(fmtTargets(await chrome.js(TARGETS_JS)));

  log("=== 版面比例：顶栏/切换/播放器/转录 ===");
  log(JSON.stringify(await chrome.js(`
    (() => {
      const q=(s)=>document.querySelector(s);
      const box=(el)=>el?{top:Math.round(el.getBoundingClientRect().top),h:Math.round(el.getBoundingClientRect().height),bottom:Math.round(el.getBoundingClientRect().bottom)}:null;
      const header=q('header');
      const paneSwitch=[...document.querySelectorAll('button')].find(b=>/视频与转录/.test(b.textContent||''));
      const player=q('[class*="playerPanel"],[class*="player"]');
      const seam=q('[class*="seam"]');
      const left=q('[data-pane-role="transcript"]');
      const right=q('[data-pane-role]:not([data-pane-role="transcript"])');
      const media=q('video,iframe,audio');
      const scroller=[...document.querySelectorAll('*')].filter(e=>{const cs=getComputedStyle(e);return (cs.overflowY==='auto'||cs.overflowY==='scroll')&&e.scrollHeight>e.clientHeight+10;}).map(e=>({cls:(typeof e.className==='string'?e.className:'').slice(0,40),h:Math.round(e.clientHeight),sh:e.scrollHeight,top:Math.round(e.getBoundingClientRect().top)}));
      return {innerHeight, header:box(header), paneSwitch: paneSwitch?{...box(paneSwitch),w:Math.round(paneSwitch.getBoundingClientRect().width),x:Math.round(paneSwitch.getBoundingClientRect().left)}:null,
        player:box(player), seam: seam?{...box(seam), ta:getComputedStyle(seam).touchAction}:null, media:box(media), left:box(left), right:box(right), scrollers:scroller};
    })()`), null, 1));

  log("=== 单栏切换按钮 ===");
  log(JSON.stringify(await chrome.js(`
    (() => [...document.querySelectorAll('button')].filter(b=>/视频与转录|AI 工作区/.test(b.textContent||''))
      .map(b=>{const r=b.getBoundingClientRect(); return {t:b.textContent.trim(),x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),pressed:b.getAttribute('aria-pressed')};}))()`)));

  // --- 触屏滚动转录 ---
  const before = await chrome.js(`(()=>{const s=[...document.querySelectorAll('*')].find(e=>{const cs=getComputedStyle(e);return (cs.overflowY==='auto')&&e.scrollHeight>e.clientHeight+50;}); return s?{cls:(typeof s.className==='string'?s.className:'').slice(0,30),top:s.scrollTop}:null;})()`);
  log("=== 滚动前 ===", JSON.stringify(before));
  await chrome.swipe({x:187,y:700},{x:187,y:250},{steps:14,pauseMs:12});
  await sleep(600);
  log("=== 触摸滚动后 ===", JSON.stringify(await chrome.js(`
    (()=>{const s=[...document.querySelectorAll('*')].find(e=>{const cs=getComputedStyle(e);return (cs.overflowY==='auto')&&e.scrollHeight>e.clientHeight+50;});
      return {docScrollY:Math.round(scrollY), paneScroll: s?Math.round(s.scrollTop):null};})()`)));
  await chrome.shot(`${SHOTS}/31-detail-375-scrolled.png`);

  // --- 点句子 seek 命中 ---
  log("=== 句子命中框 ===");
  log(JSON.stringify(await chrome.js(`
    (() => { const segs=[...document.querySelectorAll('[class*="segment"],[data-seg],[class*="sentence"]')].slice(0,6);
      return segs.map(s=>{const r=s.getBoundingClientRect(); const cs=getComputedStyle(s);
        return {cls:(typeof s.className==='string'?s.className:'').slice(0,34),w:Math.round(r.width),h:Math.round(r.height),fs:cs.fontSize,lh:cs.lineHeight,us:cs.webkitUserSelect||cs.userSelect,tap:cs.webkitTapHighlightColor,txt:s.textContent.trim().slice(0,18)};});})()`), null, 1));
  log("=== 时间戳命中框 ===");
  log(JSON.stringify(await chrome.js(`
    (() => [...document.querySelectorAll('button[class*="stamp"],button[class*="time"],[class*="timestamp"]')].slice(0,5)
      .map(s=>{const r=s.getBoundingClientRect();return{t:s.textContent.trim().slice(0,10),w:Math.round(r.width),h:Math.round(r.height),tag:s.tagName};}))()`)));

  // --- 切到 AI 工作区 ---
  const sw = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/AI 工作区/.test(x.textContent||'')); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  const tSwitch = Date.now();
  await chrome.tap(sw.x, sw.y);
  await sleep(80);
  const mid = await chrome.js(`(()=>{const w=document.querySelector('[class*="workspace"]'); return w?w.getAttribute('data-pane'):null;})()`);
  await sleep(500);
  log(`=== 切到 AI 工作区：80ms 时 data-pane=${mid}，总耗时 ${Date.now()-tSwitch}ms ===`);
  log(JSON.stringify(await chrome.js(`
    (()=>{const w=document.querySelector('[class*="workspace"]');
      const tabs=[...document.querySelectorAll('[role="tab"]')].map(t=>{const r=t.getBoundingClientRect();return{t:t.textContent.trim(),x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),sel:t.getAttribute('aria-selected')}});
      return {pane:w?w.getAttribute('data-pane'):null, tabs, innerWidth};})()`), null, 1));
  await chrome.shot(`${SHOTS}/32-detail-375-aside.png`);

  // 左右滑手势？在 AI 面板上向右滑，看会不会切回
  await chrome.swipe({x:60,y:400},{x:340,y:400},{steps:12,pauseMs:14});
  await sleep(500);
  log("=== 右滑后 data-pane ===", await chrome.js(`(()=>{const w=document.querySelector('[class*="workspace"]'); return w?w.getAttribute('data-pane'):null;})()`));

  log("=== console errors ===", JSON.stringify(chrome.console_errors().slice(0,5)));
} finally { await chrome.close(); }
