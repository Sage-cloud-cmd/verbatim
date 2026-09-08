// J4-4b 思维导图触屏细测
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, mobileLogin } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const TASK = process.argv[2] || "seed-mm-rich";
const ws = `document.querySelector('[class*="workspace"]')`;
const CV = `document.querySelector('[class*="canvas"]')`;
const ST = `document.querySelector('[class*="stage"]')`;


async function tapBtn(chrome, re) {
  const p = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button,[role="tab"]')].find(x=>${re}.test((x.textContent||'').trim())&&x.getBoundingClientRect().width>0); if(!b) return null; const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  if(!p) throw new Error("找不到按钮 "+String(re));
  await chrome.tap(p.x, p.y);
  return p;
}

const chrome = await Chrome.launch({ name:"j4-mm", width:375, height:812 });
try{
  await mobileLogin(chrome,"member-active-2@example.test","probe-pass-12345");
  await chrome.goto(`${BASE}/tasks/${TASK}`, false);
  for(let i=0;i<120;i++){ if(await chrome.js(`!!document.querySelector('[class*="sentence"]')`)) break; await sleep(150); }
  await sleep(1500);
  await tapBtn(chrome, "/AI 工作区/"); await sleep(700);
  await chrome.js(`${ws}.scrollTop=0`); await sleep(300);
  await tapBtn(chrome, "/思维导图/"); await sleep(2200);
  await chrome.js(`${ws}.scrollTop=0`); await sleep(400);

  const info = () => chrome.js(`
    (()=>{const cv=${CV}; const st=${ST};
      if(!cv) return {err:'no canvas'};
      const r=cv.getBoundingClientRect(); const cs=getComputedStyle(cv);
      const sr=st?st.getBoundingClientRect():null;
      const zoomLabel=[...document.querySelectorAll('*')].filter(e=>e.children.length===0&&/^\\d+%$/.test(e.textContent.trim()))[0];
      const cards=[...document.querySelectorAll('[class*="card"]')].filter(c=>c.getBoundingClientRect().width>0);
      const inViewCards=cards.filter(c=>{const q=c.getBoundingClientRect(); return q.left>=0&&q.right<=innerWidth&&q.top>=r.top&&q.bottom<=Math.min(r.bottom,innerHeight);});
      const sample=cards[0]?cards[0].getBoundingClientRect():null;
      const fold=document.querySelector('[class*="fold"]'); const fr=fold?fold.getBoundingClientRect():null;
      const edit=[...document.querySelectorAll('[class*="edit"]')].find(e=>e.getBoundingClientRect().width>0); const er=edit?edit.getBoundingClientRect():null;
      return {canvas:{top:Math.round(r.top),h:Math.round(r.height),w:Math.round(r.width),bottom:Math.round(r.bottom),ta:cs.touchAction,cssH:cs.height},
        visibleCanvasH: Math.round(Math.min(r.bottom,innerHeight)-Math.max(r.top,0)),
        innerHeight, wsScroll: Math.round(${ws}.scrollTop), wsScrollH: ${ws}.scrollHeight, wsClientH: ${ws}.clientHeight,
        stageTransform: st?getComputedStyle(st).transform:null, stageInline: st?st.style.transform:null,
        zoom: zoomLabel?zoomLabel.textContent.trim():null,
        cardCount: cards.length, inViewCards: inViewCards.length,
        sampleCard: sample?{w:Math.round(sample.width),h:Math.round(sample.height),x:Math.round(sample.left),y:Math.round(sample.top)}:null,
        foldPx: fr?{w:Math.round(fr.width),h:Math.round(fr.height)}:null,
        editPx: er?{w:Math.round(er.width),h:Math.round(er.height)}:null};})()`);

  log("=== 思维导图初始（375）===");
  let a = await info();
  if (a.err) {
    log("DEBUG tabs:", JSON.stringify(await chrome.js(`[...document.querySelectorAll('[role="tab"]')].map(t=>({t:t.textContent.trim(),sel:t.getAttribute('aria-selected'),y:Math.round(t.getBoundingClientRect().top)}))`)));
    log("DEBUG classes:", JSON.stringify(await chrome.js(`[...new Set([...document.querySelectorAll('[class]')].map(e=>typeof e.className==='string'?e.className.split(' ')[0]:'').filter(c=>/canvas|stage|mind|card/i.test(c)))]`)));
    log("DEBUG body text:", (await chrome.js(`document.body.innerText.slice(0,400)`)));
    const mm = await chrome.js(`(()=>{const t=[...document.querySelectorAll('[role="tab"]')].find(x=>/思维导图/.test(x.textContent||'')); if(!t) return null; const r=t.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
    if (mm) { await chrome.tap(mm.x, mm.y); await sleep(2000); await chrome.js(`${ws}.scrollTop=0`); await sleep(400); a = await info(); }
  }
  log(JSON.stringify(a, null, 1));
  await chrome.shot(`${SHOTS}/50-mm-375-initial.png`);

  const cx = Math.round(a.canvas.w/2 + 16), cy = Math.round(Math.max(a.canvas.top,0) + a.visibleCanvasH/2);
  log("手势中心:", cx, cy);

  // 双指放大
  await chrome.pinch({x:cx,y:cy}, 70, 220, {steps:14,pauseMs:16}); await sleep(500);
  const b = await info();
  log("=== 双指放大后 ===", JSON.stringify({zoom:b.zoom, stage:b.stageInline, wsScroll:b.wsScroll, docScrollY: await chrome.js('Math.round(scrollY)')}));
  await chrome.shot(`${SHOTS}/51-mm-375-pinch-in.png`);
  // 双指缩小
  await chrome.pinch({x:cx,y:cy}, 220, 70, {steps:14,pauseMs:16}); await sleep(500);
  const c = await info();
  log("=== 双指缩小后 ===", JSON.stringify({zoom:c.zoom, stage:c.stageInline}));

  // 单指平移
  const beforePan = (await info()).stageInline;
  const wsBefore = await chrome.js(`Math.round(${ws}.scrollTop)`);
  await chrome.swipe({x:cx-70,y:cy+40},{x:cx+90,y:cy-50},{steps:14,pauseMs:16}); await sleep(500);
  const d = await info();
  log("=== 单指平移 ===", JSON.stringify({before:beforePan, after:d.stageInline, wsScroll:`${wsBefore}->${d.wsScroll}`, docScrollY: await chrome.js('Math.round(scrollY)')}));
  await chrome.shot(`${SHOTS}/52-mm-375-pan.png`);

  // 适合画布
  await tapBtn(chrome, "/适合画布/"); await sleep(900);
  const e = await info();
  log("=== 适合画布后 ===", JSON.stringify({zoom:e.zoom, inViewCards:e.inViewCards, cardCount:e.cardCount, sampleCard:e.sampleCard, foldPx:e.foldPx, editPx:e.editPx}));
  await chrome.shot(`${SHOTS}/53-mm-375-fit.png`);

  // 点节点
  const node = await chrome.js(`
    (()=>{const cv=${CV}; const r=cv.getBoundingClientRect();
      const cards=[...document.querySelectorAll('[class*="card"]')].filter(c=>{const q=c.getBoundingClientRect(); return q.width>10&&q.left>=0&&q.right<=innerWidth&&q.top>=Math.max(r.top,0)&&q.bottom<=Math.min(r.bottom,innerHeight);});
      const c=cards[Math.min(1,cards.length-1)]; if(!c) return null; const q=c.getBoundingClientRect();
      return {x:Math.round(q.left+q.width/2),y:Math.round(q.top+q.height/2),w:Math.round(q.width),h:Math.round(q.height),t:c.textContent.trim().slice(0,20)};})()`);
  log("=== 待点节点 ===", JSON.stringify(node));
  if(node){
    await chrome.tap(node.x,node.y); await sleep(600);
    log("点后:", JSON.stringify(await chrome.js(`
      (()=>{const s=document.querySelector('[data-selected="true"]');
        const ed=[...document.querySelectorAll('[class*="edit"]')].filter(e=>e.getBoundingClientRect().width>0).map(e=>{const r=e.getBoundingClientRect();return{w:Math.round(r.width),h:Math.round(r.height)}});
        return {selected:!!s, selText: s?s.textContent.trim().slice(0,18):null, visibleEditBtns: ed.slice(0,3)};})()`)));
    await chrome.shot(`${SHOTS}/54-mm-375-node-selected.png`);
    // 编辑
    const ed = await chrome.js(`(()=>{const e=[...document.querySelectorAll('[class*="edit"]')].find(x=>x.getBoundingClientRect().width>0&&/编辑/.test(x.textContent||x.getAttribute('aria-label')||'')); if(!e) return null; const r=e.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),w:Math.round(r.width),h:Math.round(r.height)};})()`);
    log("编辑按钮:", JSON.stringify(ed));
    if(ed){ await chrome.tap(ed.x,ed.y); await sleep(600);
      log("编辑态:", JSON.stringify(await chrome.js(`
        (()=>{const ta=document.querySelector('[class*="editor"] textarea,[class*="editor"] input');
          const r=ta?ta.getBoundingClientRect():null;
          return {hasEditor: !!document.querySelector('[class*="editor"]'), field: r?{w:Math.round(r.width),h:Math.round(r.height),top:Math.round(r.top),fs:getComputedStyle(ta).fontSize}:null};})()`)));
      await chrome.shot(`${SHOTS}/55-mm-375-node-edit.png`);
      await chrome.key("Escape"); await sleep(400);
    }
  }

  // 全屏
  const fsBtn = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='全屏'||/全屏/.test(x.getAttribute('aria-label')||'')); if(!b) return null; const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),w:Math.round(r.width),h:Math.round(r.height)};})()`);
  log("=== 全屏按钮 ===", JSON.stringify(fsBtn));
  if(fsBtn){ await chrome.tap(fsBtn.x,fsBtn.y); await sleep(900);
    log("全屏后:", JSON.stringify(await chrome.js(`
      (()=>{const root=document.querySelector('[data-fullscreen="true"]'); const cv=${CV}; const r=cv?cv.getBoundingClientRect():null;
        const exit=[...document.querySelectorAll('button')].find(x=>/退出全屏|退出|收起全屏/.test((x.getAttribute('aria-label')||x.textContent||'')));
        const er=exit?exit.getBoundingClientRect():null;
        return {isFs:!!root, canvas:r?{top:Math.round(r.top),h:Math.round(r.height),w:Math.round(r.width)}:null, innerHeight,innerWidth,
          exit: er?{t:(exit.getAttribute('aria-label')||exit.textContent).trim().slice(0,12),w:Math.round(er.width),h:Math.round(er.height),x:Math.round(er.left),y:Math.round(er.top)}:null};})()`), null, 1));
    await chrome.shot(`${SHOTS}/56-mm-375-fullscreen.png`);
    await chrome.key("Escape"); await sleep(600);
    log("Esc 退出全屏:", await chrome.js(`!document.querySelector('[data-fullscreen="true"]')`));
  }
  log("=== console errors ===", JSON.stringify(chrome.console_errors().slice(0,5)));
} finally { await chrome.close(); }
