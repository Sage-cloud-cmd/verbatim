import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, TARGETS_JS, fmtTargets, mobileLogin } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
async function tapBtn(chrome, re){
  const p=await chrome.js(`(()=>{const b=[...document.querySelectorAll('button,[role="tab"]')].find(x=>${re}.test((x.textContent||'').trim())&&x.getBoundingClientRect().width>0); if(!b) return null; const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  if(!p) return null; await chrome.tap(p.x,p.y); return p;
}
// A. 暗色高亮句对比度
{
  const chrome = await Chrome.launch({ name:"j4-dark", width:375, height:812 });
  try{
    await mobileLogin(chrome,"member-active-2@example.test","probe-pass-12345");
    await chrome.emulate_media([{name:"prefers-color-scheme",value:"dark"}]);
    await chrome.goto(`${BASE}/tasks/seed-mm-full`, false);
    for(let i=0;i<120;i++){ if(await chrome.js(`!!document.querySelector('[class*="sentence"]')`)) break; await sleep(150); }
    await sleep(1500);
    log("=== 暗色：正在播的那一句 / 光标句 的前景背景 ===");
    log(JSON.stringify(await chrome.js(`
      (()=>{const s=document.querySelector('[class*="sentence"]');
        s.setAttribute('data-active','true');
        const cs=getComputedStyle(s);
        const root=getComputedStyle(document.documentElement);
        const lin=(c)=>{c/=255;return c<=0.03928?c/12.92:Math.pow((c+0.055)/1.055,2.4)};
        const L=(p)=>0.2126*lin(p[0])+0.7152*lin(p[1])+0.0722*lin(p[2]);
        const parse=(x)=>{const m=x.match(/rgba?\\(([^)]+)\\)/); return m? m[1].split(',').map(Number):null;};
        const fg=parse(cs.color), bg=parse(cs.backgroundColor);
        let ratio=null;
        if(fg&&bg&&bg[3]!==0){const a=L(fg),b=L(bg); ratio=Math.round(((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05))*100)/100;}
        return {color:cs.color, bg:cs.backgroundColor, ratio,
          brandSoftHover: root.getPropertyValue('--brand-soft-hover').trim(),
          brandOnSoft: root.getPropertyValue('--brand-on-soft').trim(),
          scheme: matchMedia('(prefers-color-scheme: dark)').matches};})()`), null, 1));
    await chrome.shot(`${SHOTS}/83-detail-dark-active-sentence.png`);
  } finally { await chrome.close(); }
}
// B. admin 表单区
{
  const chrome = await Chrome.launch({ name:"j4-admin2", width:375, height:812 });
  try{
    await mobileLogin(chrome,"owner@example.test","probe-pass-12345");
    await chrome.goto(`${BASE}/admin`, false);
    for(let i=0;i<120;i++){ if(await chrome.js(`document.body.innerText.length>200`)) break; await sleep(150); }
    await sleep(1200);
    for (const [re,tag] of [["/^注册与名额/","register"],["/^共享 AI/","sharedai"],["/^操作记录/","audit"]]) {
      const p = await tapBtn(chrome, re);
      if(!p){ log("找不到分区", re); continue; }
      await sleep(1000);
      log(`\n=== 分区 ${tag} @375 ===`);
      log(JSON.stringify(await chrome.js(`
        (()=>{const fields=[...document.querySelectorAll('input,select,textarea')].filter(e=>{const r=e.getBoundingClientRect();return r.width>2&&r.height>2;})
            .map(e=>{const r=e.getBoundingClientRect();return{id:e.id||e.name||e.type,w:Math.round(r.width),h:Math.round(r.height),x:Math.round(r.left),y:Math.round(r.top)}});
          const xs=[...new Set(fields.map(f=>f.x))];
          const small=[...document.querySelectorAll('button,a[href],[role="menuitem"]')].filter(e=>{const r=e.getBoundingClientRect(); return r.width>0&&(r.width<44||r.height<44);})
            .map(e=>{const r=e.getBoundingClientRect();return{t:(e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,14),w:Math.round(r.width),h:Math.round(r.height)}});
          return {hOverflow:document.documentElement.scrollWidth>innerWidth, scrollWidth:document.documentElement.scrollWidth,
            fieldCount:fields.length, columnXs:xs, singleColumn:xs.length<=2, fields:fields.slice(0,10), smallTargets:small.slice(0,10),
            pageH: document.documentElement.scrollHeight};})()`), null, 1));
      await chrome.shot(`${SHOTS}/74-admin-375-${tag}.png`);
    }
    // 账号行 ⋯ 菜单（短屏内是否完整）
    await tapBtn(chrome,"/^账号管理/"); await sleep(1000);
    const more = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/的更多操作|更多操作/.test(x.getAttribute('aria-label')||'')); if(!b) return null; b.scrollIntoView({block:'end'}); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),t:b.getAttribute('aria-label')};})()`);
    log("\n=== 账号行 ⋯（滚到屏幕底部再开）===", JSON.stringify(more));
    if(more){ await chrome.tap(more.x,more.y); await sleep(700);
      log(JSON.stringify(await chrome.js(`
        (()=>{const m=document.querySelector('[role="menu"]'); if(!m) return null; const r=m.getBoundingClientRect();
          return {menu:{y:Math.round(r.top),bottom:Math.round(r.bottom),h:Math.round(r.height),w:Math.round(r.width)},innerHeight,
            clipped: r.bottom>innerHeight||r.top<0,
            items:[...m.querySelectorAll('[role="menuitem"]')].map(i=>{const q=i.getBoundingClientRect();return{t:i.textContent.trim().slice(0,12),h:Math.round(q.height),y:Math.round(q.top),inView:q.top>=0&&q.bottom<=innerHeight}})};})()`), null, 1));
      await chrome.shot(`${SHOTS}/75-admin-375-rowmenu-bottom.png`);
    }
    log("=== console errors ===", JSON.stringify(chrome.console_errors().slice(0,5)));
  } finally { await chrome.close(); }
}
