// J4-7/8 录音弹窗 / toast 遮挡 / 对比度 / 禁用重试原因 / 长按选中
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, mobileLogin } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const CONTRAST = `
(() => {
  const lin=(c)=>{c/=255;return c<=0.03928?c/12.92:Math.pow((c+0.055)/1.055,2.4)};
  const L=(rgb)=>0.2126*lin(rgb[0])+0.7152*lin(rgb[1])+0.0722*lin(rgb[2]);
  const parse=(s)=>{const m=s.match(/rgba?\\(([^)]+)\\)/); if(!m) return null; const p=m[1].split(',').map(x=>parseFloat(x)); return {rgb:[p[0],p[1],p[2]],a:p.length>3?p[3]:1};};
  const bgOf=(el)=>{let e=el; while(e){const c=parse(getComputedStyle(e).backgroundColor); if(c&&c.a>0.05) return c.rgb; e=e.parentElement;} return [255,255,255];};
  const out=[]; const seen=new Set();
  for (const el of document.querySelectorAll('*')) {
    let has=false; for(const n of el.childNodes) if(n.nodeType===3&&n.textContent.trim()) has=true;
    if(!has) continue;
    const r=el.getBoundingClientRect(); if(!r.width||!r.height) continue;
    const cs=getComputedStyle(el); const fg=parse(cs.color); if(!fg) continue;
    const bg=bgOf(el);
    const l1=L(fg.rgb),l2=L(bg); const ratio=(Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05);
    const fs=parseFloat(cs.fontSize); const bold=parseInt(cs.fontWeight)>=700;
    const large = fs>=24 || (fs>=18.66 && bold);
    const need = large?3:4.5;
    if (ratio < need) {
      const k=el.tagName+'|'+(typeof el.className==='string'?el.className:'')+'|'+cs.color;
      if(seen.has(k)) continue; seen.add(k);
      out.push({tag:el.tagName.toLowerCase(),cls:(typeof el.className==='string'?el.className:'').slice(0,40),fs:cs.fontSize,color:cs.color,ratio:Math.round(ratio*100)/100,need,txt:el.textContent.trim().slice(0,20)});
    }
  }
  return out.slice(0,20);
})()`;

const chrome = await Chrome.launch({ name:"j4-misc", width:375, height:812 });
try{
  await mobileLogin(chrome,"member-active-2@example.test","probe-pass-12345");
  await chrome.goto(`${BASE}/`, "main"); await sleep(1200);

  log("=== 工作台对比度不足（浅色）===");
  log(JSON.stringify(await chrome.js(CONTRAST), null, 1));

  log("\n=== 禁用重试：触屏能不能看到原因 ===");
  log(JSON.stringify(await chrome.js(`
    (()=>{const b=[...document.querySelectorAll('button')].find(x=>/不能重试/.test(x.getAttribute('aria-label')||'')||/重试/.test((x.textContent||'').trim()));
      if(!b) return null; const r=b.getBoundingClientRect();
      return {label:b.getAttribute('aria-label'), title:b.getAttribute('title'), text:b.textContent.trim(), disabled:b.disabled,
        ariaDisabled:b.getAttribute('aria-disabled'), describedby:b.getAttribute('aria-describedby'),
        visibleReasonNearby: (()=>{const row=b.closest('li'); return row? /不能重试|媒体已不存在|重新上传/.test(row.innerText):null;})(),
        rowText: (()=>{const row=b.closest('li'); return row?row.innerText.replace(/\\n/g,' | ').slice(0,140):null;})()};})()`), null, 1));

  log("\n=== 长按选中 / 双击缩放相关 ===");
  log(JSON.stringify(await chrome.js(`
    (()=>{const li=document.querySelector('li[class*="task"]'); const t=document.querySelector('[class*="taskTitle"]');
      const cs=(e)=>e?{us:getComputedStyle(e).webkitUserSelect||getComputedStyle(e).userSelect, ta:getComputedStyle(e).touchAction, tch:getComputedStyle(e).webkitTouchCallout}:null;
      return {row:cs(li), title:cs(t), body:cs(document.body), html:cs(document.documentElement)};})()`)));

  // --- 录音弹窗 ---
  const av = await chrome.js(`(()=>{const b=document.querySelector('button[aria-label="账号与设置"]'); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  await chrome.tap(av.x,av.y); await sleep(500);
  const it = await chrome.js(`(()=>{const i=[...document.querySelectorAll('[role="menuitem"]')].find(x=>/录音转录/.test(x.textContent)); const r=i.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  await chrome.tap(it.x,it.y); await sleep(800);
  log("\n=== 录音弹窗按钮 ===");
  log(JSON.stringify(await chrome.js(`
    (()=>{const d=document.querySelector('[role="dialog"]'); if(!d) return null; const r=d.getBoundingClientRect();
      return {box:{x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height)},innerHeight,
        buttons:[...d.querySelectorAll('button')].map(b=>{const q=b.getBoundingClientRect();return{t:(b.getAttribute('aria-label')||b.textContent||'').trim().slice(0,14),w:Math.round(q.width),h:Math.round(q.height),x:Math.round(q.left),y:Math.round(q.top),small:q.width<44||q.height<44}}),
        text:d.innerText.replace(/\\n/g,' | ').slice(0,220)};})()`), null, 1));
  await chrome.shot(`${SHOTS}/80-record-375.png`);
  await chrome.key("Escape"); await sleep(400);

  // --- 详情页 toast 是否挡住底部 ---
  await chrome.goto(`${BASE}/tasks/seed-mm-full`, false);
  for(let i=0;i<120;i++){ if(await chrome.js(`!!document.querySelector('[class*="sentence"]')`)) break; await sleep(150); }
  await sleep(1500);
  // 触发一个 toast：复制本段
  const cp = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/复制本段/.test(x.textContent||'')&&x.getBoundingClientRect().width>0); if(!b) return null; b.scrollIntoView({block:'center'}); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  if(cp){ await chrome.tap(cp.x,cp.y); await sleep(700);
    log("\n=== 详情页 toast ===");
    log(JSON.stringify(await chrome.js(`
      (()=>{const v=document.querySelector('[class*="viewport"]'); if(!v) return null; const r=v.getBoundingClientRect();
        const items=[...v.children].map(c=>{const q=c.getBoundingClientRect();return{t:c.innerText.replace(/\\n/g,' ').slice(0,40),x:Math.round(q.left),y:Math.round(q.top),w:Math.round(q.width),h:Math.round(q.height),bottom:Math.round(q.bottom)}});
        // 被 toast 盖住的可点元素
        const covered=[];
        for(const it of items){ for(const el of document.querySelectorAll('button,a[href]')){ const q=el.getBoundingClientRect(); if(q.width===0) continue;
          if(q.left<it.x+it.w&&q.right>it.x&&q.top<it.y+it.h&&q.bottom>it.y) covered.push({t:(el.getAttribute('aria-label')||el.textContent||'').trim().slice(0,16),y:Math.round(q.top)}); } }
        return {items, coveredControls: covered.slice(0,6), innerHeight};})()`), null, 1));
    await chrome.shot(`${SHOTS}/81-detail-375-toast.png`);
  }
  log("\n=== 详情页对比度不足 ===");
  log(JSON.stringify(await chrome.js(CONTRAST), null, 1));
  // 暗色
  await chrome.emulate_media([{name:"prefers-color-scheme",value:"dark"}]); await sleep(800);
  log("\n=== 详情页暗色对比度不足 ===");
  log(JSON.stringify(await chrome.js(CONTRAST), null, 1));
  await chrome.shot(`${SHOTS}/82-detail-375-dark.png`);
  log("\n=== console errors ===", JSON.stringify(chrome.console_errors().slice(0,5)));
} finally { await chrome.close(); }
