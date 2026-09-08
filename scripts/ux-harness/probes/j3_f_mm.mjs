// J3-F：思维导图首屏可读性 / 缩放折叠即时性 / 节点点击 seek / 编辑步数 / 全屏
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const A = '[data-pane-role="aside"]';

const chrome = await Chrome.launch({ name: "j3f", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });

  for (const tid of ["seed-mm-rich", "seed-mm-big"]) {
    await chrome.goto(`${BASE}/tasks/${tid}`, "load");
    await sleep(900);
    const t0 = Date.now();
    await chrome.clickText("思维导图", { within: A });
    await sleep(900);
    const m = await chrome.js(`(()=>{
      const pane=document.querySelector('${A}');
      const zoom=pane.querySelector('[class*="zoom"]');
      const cards=[...pane.querySelectorAll('[data-node-id]')];
      const host=pane.querySelector('[class*="root"]');
      const cs=cards.map(c=>{const r=c.getBoundingClientRect(); return {w:Math.round(r.width),h:Math.round(r.height),x:Math.round(r.x),y:Math.round(r.y)};});
      const title=cards[0]?cards[0].querySelector('h3'):null;
      const fs=title?getComputedStyle(title).fontSize:null;
      const scale=Number((zoom?zoom.textContent:'100%').replace('%',''))/100;
      const inView=cs.filter(c=>c.x>-1 && c.y>-1 && c.x<1280 && c.y<900).length;
      return {zoom: zoom?zoom.textContent:null, nodes:cards.length, inView,
        titleFontSizeCSS: fs, effectivePx: fs? Math.round(parseFloat(fs)*scale*10)/10 : null,
        firstCard: cs[0], hostH: host?host.clientHeight:null};
    })()`);
    log(`\n== ${tid} 思维导图首屏 ==`, JSON.stringify(m, null, 1), "wall", Date.now()-t0);
    await chrome.shot(`${OUT}/F-mm-${tid}.png`);
  }

  // 回到 rich
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, "load");
  await sleep(900);
  await chrome.clickText("思维导图", { within: A });
  await sleep(900);

  // 缩放即时性
  const zoomMs = await chrome.js(`(async()=>{
    const pane=document.querySelector('${A}');
    const plus=[...pane.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='放大');
    const label=pane.querySelector('[class*="zoom"]');
    const before=label.textContent;
    const t0=performance.now();
    plus.click();
    for(let i=0;i<120;i++){ if(label.textContent!==before) return {ms:Math.round((performance.now()-t0)*10)/10, before, after:label.textContent};
      await new Promise(r=>requestAnimationFrame(r)); }
    return {timeout:true};
  })()`);
  log("\n放大按钮 → 缩放标签变化：", JSON.stringify(zoomMs));

  // stage 有没有 transition（缩放会不会有动画）
  const stageCss = await chrome.js(`(()=>{
    const pane=document.querySelector('${A}');
    const stage=[...pane.querySelectorAll('div')].find(d=>d.style.transform&&d.style.transform.includes('scale'));
    const card=pane.querySelector('[data-node-id]');
    const cs=stage?getComputedStyle(stage):null;
    return {stageTransition: cs?cs.transition:null, stageDur: cs?cs.transitionDuration:null, stageProp: cs?cs.transitionProperty:null,
            cardTransition: card?getComputedStyle(card).transition:null, cardDur: card?getComputedStyle(card).transitionDuration:null};
  })()`);
  log("stage/card transition：", JSON.stringify(stageCss));

  // 折叠即时性
  const foldMs = await chrome.js(`(async()=>{
    const pane=document.querySelector('${A}');
    const cards=[...pane.querySelectorAll('[data-node-id]')].filter(c=>c.dataset.type!=='root');
    const fold=cards.map(c=>c.querySelector('button[aria-label^="收起"]')).find(Boolean);
    if(!fold) return {none:true};
    const before=pane.querySelectorAll('[data-node-id]').length;
    const t0=performance.now(); fold.click();
    for(let i=0;i<120;i++){ const n=pane.querySelectorAll('[data-node-id]').length;
      if(n!==before) return {ms:Math.round((performance.now()-t0)*10)/10, before, after:n};
      await new Promise(r=>requestAnimationFrame(r)); }
    return {timeout:true, before};
  })()`);
  log("折叠一个节点：", JSON.stringify(foldMs));

  // 全部收起
  const foldAll = await chrome.js(`(async()=>{
    const pane=document.querySelector('${A}');
    const ex=[...pane.querySelectorAll('button')].find(x=>x.textContent.trim()==='全部展开');
    if(ex){ex.click(); await new Promise(r=>setTimeout(r,500));}
    const b=[...pane.querySelectorAll('button')].find(x=>x.textContent.trim()==='全部收起');
    if(!b) return {none:true, tools:[...pane.querySelectorAll('button')].map(x=>x.textContent.trim()).slice(0,12)};
    const before=pane.querySelectorAll('[data-node-id]').length;
    const t0=performance.now(); b.click();
    for(let i=0;i<180;i++){ const n=pane.querySelectorAll('[data-node-id]').length;
      if(n!==before) return {ms:Math.round((performance.now()-t0)*10)/10, before, after:n, label:b.textContent.trim()};
      await new Promise(r=>requestAnimationFrame(r)); }
    return {timeout:true};
  })()`);
  log("全部收起：", JSON.stringify(foldAll));
  await chrome.shot(`${OUT}/F-mm-collapsed.png`);
  await chrome.js(`(()=>{const b=[...document.querySelectorAll('${A} button')].find(x=>x.textContent.trim()==='全部展开'); if(b)b.click(); return b?'expanded':'none';})()`);
  await sleep(700);

  // 节点点击是否 seek（鼠标单击卡片 vs 点时间戳）
  const clickCard = await chrome.js(`(async()=>{
    const pane=document.querySelector('${A}');
    const cards=[...pane.querySelectorAll('[data-node-id]')];
    const card=cards.find(c=>c.querySelector('[class*="timeSlot"]')&&c.dataset.type!=='root')||cards[1];
    const v=document.querySelector('video,audio'); const before=v?v.currentTime:null;
    card.click();
    await new Promise(r=>setTimeout(r,400));
    const afterCardClick=v?v.currentTime:null;
    const chip=card.querySelector('[class*="timeSlot"] button, [class*="timeSlot"] a, [class*="timeSlot"] [role="button"]')||card.querySelector('[class*="timeSlot"]');
    const rect=chip?chip.getBoundingClientRect():null;
    const t0=performance.now(); if(chip) chip.click();
    let seekMs=null, after=null;
    for(let i=0;i<120;i++){ const now=v?v.currentTime:null;
      if(v && Math.abs((now||0)-(before||0))>0.4){ seekMs=Math.round(performance.now()-t0); after=now; break; }
      await new Promise(r=>setTimeout(r,16)); }
    return {cardClickSeeked: Math.abs((afterCardClick||0)-(before||0))>0.4, selectedAfterCardClick: card.dataset.selected||null,
            chipLabel: chip?chip.textContent.trim():null, chipSize: rect?{w:Math.round(rect.width),h:Math.round(rect.height)}:null,
            seekMs, before, after};
  })()`);
  log("\n节点点击 vs 时间戳点击：", JSON.stringify(clickCard, null, 1));

  // 编辑步数
  const edit = await chrome.js(`(async()=>{
    const pane=document.querySelector('${A}');
    const card=[...pane.querySelectorAll('[data-node-id]')].find(c=>c.querySelector('[class*="edit"]'));
    const btn=card.querySelector('button[class*="edit"]');
    const t0=performance.now(); btn.click();
    await new Promise(r=>setTimeout(r,300));
    const inp=card.querySelector('input,textarea');
    return {ms:Math.round(performance.now()-t0), hasInput:Boolean(inp), focused: document.activeElement===inp,
      buttons:[...card.querySelectorAll('button')].map(b=>b.textContent.trim()),
      hint: card.innerText.slice(0,200)};
  })()`);
  log("\n节点编辑：", JSON.stringify(edit, null, 1));
  await chrome.shot(`${OUT}/F-mm-editing.png`);

  // 保存反馈
  const save = await chrome.js(`(async()=>{
    const pane=document.querySelector('${A}');
    const card=pane.querySelector('[data-editing="true"]');
    const inp=card.querySelector('input');
    const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
    set.call(inp, inp.value+'（审计改）'); inp.dispatchEvent(new Event('input',{bubbles:true}));
    const btn=[...card.querySelectorAll('button')].find(b=>/保存|完成|确定/.test(b.textContent));
    const t0=performance.now(); if(btn) btn.click();
    let savingSeen=false, savingText=null;
    for(let i=0;i<200;i++){
      const s=pane.querySelector('[class*="saving"]');
      if(s && s.textContent.trim()){savingSeen=true; savingText=s.textContent.trim();}
      if(savingSeen && s && !s.textContent.trim()) return {ms:Math.round(performance.now()-t0), savingSeen, savingText};
      await new Promise(r=>setTimeout(r,25));
    }
    return {ms:Math.round(performance.now()-t0), savingSeen, savingText, note:'未观察到保存态消失'};
  })()`);
  log("保存反馈：", JSON.stringify(save));

  // 全屏
  const fs = await chrome.js(`(async()=>{
    const pane=document.querySelector('${A}');
    const b=[...pane.querySelectorAll('button')].find(x=>x.textContent.trim()==='全屏');
    const t0=performance.now(); b.click();
    await new Promise(r=>setTimeout(r,600));
    const root=document.querySelector('[data-fullscreen="true"]');
    const r=root?root.getBoundingClientRect():null;
    return {ms:Math.round(performance.now()-t0), fullscreen:Boolean(root), rect:r?{w:Math.round(r.width),h:Math.round(r.height)}:null,
      transition: root?getComputedStyle(root).transition:null,
      zoom: root?root.querySelector('[class*="zoom"]')?.textContent:null};
  })()`);
  log("全屏：", JSON.stringify(fs));
  await chrome.shot(`${OUT}/F-mm-fullscreen.png`);
  await chrome.key("Escape");
  await sleep(500);
  const afterFs = await chrome.js(`(()=>({fullscreen:Boolean(document.querySelector('[data-fullscreen="true"]')), active:document.activeElement.textContent.trim().slice(0,10)}))()`);
  log("Esc 退出全屏：", JSON.stringify(afterFs));

  // 切走再回来：缩放/折叠/密度是否记住
  await chrome.js(`(()=>{const pane=document.querySelector('${A}');
    [...pane.querySelectorAll('button')].find(b=>b.textContent.trim()==='只看标题').click(); return 'ok';})()`);
  await sleep(300);
  const zoomBefore = await chrome.js(`document.querySelector('${A} [class*="zoom"]').textContent`);
  await chrome.clickText("AI 笔记", { within: A });
  await sleep(400);
  await chrome.clickText("思维导图", { within: A });
  await sleep(900);
  const back = await chrome.js(`(()=>{const pane=document.querySelector('${A}');
    const seg=[...pane.querySelectorAll('button')].filter(b=>['完整','只看标题'].includes(b.textContent.trim())).map(b=>[b.textContent.trim(), b.getAttribute('aria-pressed')]);
    return {zoom: pane.querySelector('[class*="zoom"]')?.textContent, density: seg, nodes: pane.querySelectorAll('[data-node-id]').length};})()`);
  log("\n切走再回来（切前 zoom=" + zoomBefore + "）：", JSON.stringify(back));

  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
