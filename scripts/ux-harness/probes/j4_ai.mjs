// J4-4 AI 工作区：三 tab / 笔记 / 问答 / 思维导图（触屏）
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, TARGETS_JS, fmtTargets, mobileLogin } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const TASK = process.argv[2] || "seed-mm-full";
const ws = `document.querySelector('[class*="workspace"]')`;

const chrome = await Chrome.launch({ name:"j4-ai", width:375, height:812 });
try{
  await mobileLogin(chrome,"member-active-2@example.test","probe-pass-12345");
  await chrome.goto(`${BASE}/tasks/${TASK}`, false);
  for(let i=0;i<120;i++){ if(await chrome.js(`!!document.querySelector('[class*="sentence"]')`)) break; await sleep(150); }
  await sleep(2000);
  const aside = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/AI 工作区/.test(x.textContent||'')); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  await chrome.tap(aside.x, aside.y); await sleep(600);
  await chrome.js(`${ws}.scrollTop=0`); await sleep(400);

  log("=== AI 工作区 tab 行（375）===");
  log(JSON.stringify(await chrome.js(`
    (()=>{const tabs=[...document.querySelectorAll('[role="tab"]')].filter(t=>/AI 笔记|问 AI|思维导图/.test(t.textContent||''));
      const head=tabs[0]?tabs[0].closest('[class*="panelHead"],[class*="head"]'):null;
      const hr=head?head.getBoundingClientRect():null;
      return {headH: hr?Math.round(hr.height):null, headTop: hr?Math.round(hr.top):null,
        tabs:tabs.map(t=>{const r=t.getBoundingClientRect();return{t:t.textContent.trim(),x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),sel:t.getAttribute('aria-selected')}}),
        innerWidth};})()`), null, 1));
  await chrome.shot(`${SHOTS}/40-ai-375-notes.png`);
  log("=== AI 笔记面板命中框 ===");
  log(fmtTargets(await chrome.js(TARGETS_JS), {onlySmall:false}).split("\n").slice(0,28).join("\n"));

  // --- 问 AI ---
  const askTab = await chrome.js(`(()=>{const t=[...document.querySelectorAll('[role="tab"]')].find(x=>/问 AI/.test(x.textContent||'')); const r=t.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  const tAsk=Date.now(); await chrome.tap(askTab.x, askTab.y); await sleep(500);
  log(`\n=== 切到「问 AI」 ${Date.now()-tAsk}ms ===`);
  log(JSON.stringify(await chrome.js(`
    (()=>{const ta=document.querySelector('textarea'); const r=ta?ta.getBoundingClientRect():null;
      const send=[...document.querySelectorAll('button')].find(b=>/发送|提问|问/.test(b.textContent||'')&&b.getBoundingClientRect().width>0);
      const sr=send?send.getBoundingClientRect():null;
      return {textarea: r?{top:Math.round(r.top),h:Math.round(r.height),w:Math.round(r.width),fs:getComputedStyle(ta).fontSize}:null,
        send: sr?{t:send.textContent.trim().slice(0,10),w:Math.round(sr.width),h:Math.round(sr.height),top:Math.round(sr.top),inView:sr.bottom<=innerHeight}:null,
        innerHeight, scrollTop: Math.round(${ws}.scrollTop)};})()`), null, 1));
  await chrome.shot(`${SHOTS}/41-ai-375-ask.png`);
  // 软键盘
  if (await chrome.js(`!!document.querySelector('textarea')`)) {
    await chrome.js(`document.querySelector('textarea').focus()`);
    await chrome.viewport(375,512,true,true); await sleep(500);
    log("--- 问 AI + 软键盘(512) ---", JSON.stringify(await chrome.js(`
      (()=>{const ta=document.querySelector('textarea'); const r=ta.getBoundingClientRect();
        const send=[...document.querySelectorAll('button')].find(b=>/发送|提问/.test(b.textContent||'')&&b.getBoundingClientRect().width>0);
        const sr=send?send.getBoundingClientRect():null;
        return {taTop:Math.round(r.top),taBottom:Math.round(r.bottom),taInView:r.bottom<=innerHeight,innerHeight,
          sendBottom: sr?Math.round(sr.bottom):null, sendInView: sr?sr.bottom<=innerHeight:null};})()`)));
    await chrome.shot(`${SHOTS}/42-ai-375-ask-keyboard.png`);
    await chrome.viewport(375,812,true,true); await sleep(300);
  }

  // --- 思维导图 ---
  const mmTab = await chrome.js(`(()=>{const t=[...document.querySelectorAll('[role="tab"]')].find(x=>/思维导图/.test(x.textContent||'')); const r=t.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  const tMM=Date.now(); await chrome.tap(mmTab.x, mmTab.y); await sleep(1500);
  log(`\n=== 切到「思维导图」 ${Date.now()-tMM}ms ===`);
  const mmBox = await chrome.js(`
    (()=>{const c=document.querySelector('[class*="canvas"],svg'); if(!c) return null; const r=c.getBoundingClientRect(); const cs=getComputedStyle(c);
      return {top:Math.round(r.top),h:Math.round(r.height),w:Math.round(r.width),ta:cs.touchAction,
        cx:Math.round(r.left+r.width/2), cy:Math.round(r.top+r.height/2), innerHeight};})()`);
  log("画布:", JSON.stringify(mmBox));
  log("导图控件:", JSON.stringify(await chrome.js(`
    (()=>[...document.querySelectorAll('button')].filter(b=>b.getBoundingClientRect().width>0 && b.getBoundingClientRect().top>200)
      .map(b=>{const r=b.getBoundingClientRect();return{t:(b.getAttribute('aria-label')||b.textContent||'').trim().slice(0,14),w:Math.round(r.width),h:Math.round(r.height),x:Math.round(r.left),y:Math.round(r.top),small:r.width<44||r.height<44}}).slice(0,20))()`), null, 1));
  await chrome.shot(`${SHOTS}/43-ai-375-mindmap.png`);

  if (mmBox) {
    const scaleBefore = await chrome.js(`(()=>{const g=document.querySelector('svg g[transform],[class*="viewportLayer"]'); return g?g.getAttribute('transform')||getComputedStyle(g).transform:null;})()`);
    log("缩放前 transform:", scaleBefore);
    // 双指放大
    await chrome.pinch({x:mmBox.cx,y:mmBox.cy}, 80, 240, {steps:12,pauseMs:16});
    await sleep(500);
    log("双指放大后 transform:", await chrome.js(`(()=>{const g=document.querySelector('svg g[transform],[class*="viewportLayer"]'); return g?g.getAttribute('transform')||getComputedStyle(g).transform:null;})()`));
    log("页面是否被一起滚:", JSON.stringify(await chrome.js(`({docScrollY:Math.round(scrollY), wsScroll:Math.round(${ws}.scrollTop)})`)));
    await chrome.shot(`${SHOTS}/44-ai-375-mindmap-pinch.png`);
    // 单指平移
    const wsBefore = await chrome.js(`Math.round(${ws}.scrollTop)`);
    await chrome.swipe({x:mmBox.cx-60,y:mmBox.cy},{x:mmBox.cx+90,y:mmBox.cy-40},{steps:12,pauseMs:16});
    await sleep(500);
    log("单指平移后 transform:", await chrome.js(`(()=>{const g=document.querySelector('svg g[transform],[class*="viewportLayer"]'); return g?g.getAttribute('transform')||getComputedStyle(g).transform:null;})()`));
    log("平移时容器滚动:", wsBefore, "->", await chrome.js(`Math.round(${ws}.scrollTop)`));
    await chrome.shot(`${SHOTS}/45-ai-375-mindmap-pan.png`);
    // 节点点击
    const node = await chrome.js(`
      (()=>{const n=[...document.querySelectorAll('[class*="node"],g[data-node],[data-node-id]')].filter(e=>{const r=e.getBoundingClientRect();return r.width>20&&r.height>10&&r.top>250&&r.bottom<innerHeight})[0];
        if(!n) return null; const r=n.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),w:Math.round(r.width),h:Math.round(r.height),t:(n.textContent||'').trim().slice(0,16)};})()`);
    log("可点节点:", JSON.stringify(node));
    if(node){ await chrome.tap(node.x,node.y); await sleep(600);
      log("点节点后:", JSON.stringify(await chrome.js(`
        (()=>({selected: !!document.querySelector('[data-selected="true"],[aria-selected="true"][class*="node"],[class*="nodeSelected"]'),
          dialog: !!document.querySelector('[role="dialog"]'),
          detailPanel: !!document.querySelector('[class*="inspector"],[class*="nodePanel"]')}))()`)));
      await chrome.shot(`${SHOTS}/46-ai-375-mindmap-nodetap.png`);
    }
    // 全屏
    const fs = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/全屏|放大|展开/.test((x.getAttribute('aria-label')||x.textContent||''))); if(!b) return null; const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),t:(b.getAttribute('aria-label')||b.textContent).trim(),w:Math.round(r.width),h:Math.round(r.height)};})()`);
    log("全屏按钮:", JSON.stringify(fs));
    if(fs){ await chrome.tap(fs.x,fs.y); await sleep(800);
      log("全屏后:", JSON.stringify(await chrome.js(`
        (()=>{const c=document.querySelector('[class*="fullscreen"],[data-fullscreen="true"]');
          const cv=document.querySelector('svg'); const r=cv?cv.getBoundingClientRect():null;
          const exit=[...document.querySelectorAll('button')].find(x=>/退出|关闭|收起/.test((x.getAttribute('aria-label')||x.textContent||'')));
          const er=exit?exit.getBoundingClientRect():null;
          return {isFs:!!c, canvas: r?{top:Math.round(r.top),h:Math.round(r.height),w:Math.round(r.width)}:null,
            exit: er?{t:(exit.getAttribute('aria-label')||exit.textContent).trim().slice(0,10),w:Math.round(er.width),h:Math.round(er.height),x:Math.round(er.left),y:Math.round(er.top)}:null, innerHeight,innerWidth};})()`), null, 1));
      await chrome.shot(`${SHOTS}/47-ai-375-mindmap-fullscreen.png`);
      await chrome.key("Escape"); await sleep(500);
      log("Esc 后是否退出全屏:", await chrome.js(`!document.querySelector('[class*="fullscreen"],[data-fullscreen="true"]')`));
    }
  }
  log("\n=== console errors ===", JSON.stringify(chrome.console_errors().slice(0,6)));
} finally { await chrome.close(); }
