// J4-6 站长后台 375。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, TARGETS_JS, GLOBAL_JS, fmtTargets, mobileLogin } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const chrome = await Chrome.launch({ name:"j4-admin", width:375, height:812 });
try{
  await mobileLogin(chrome,"owner@example.test","probe-pass-12345");
  await chrome.goto(`${BASE}/admin`, false);
  for(let i=0;i<120;i++){ if(await chrome.js(`document.body.innerText.length>200`)) break; await sleep(150); }
  await sleep(1500);
  log("=== 全局 375 admin ===");
  const g = await chrome.js(GLOBAL_JS);
  log(JSON.stringify({hOverflow:g.hOverflow, scrollWidth:g.scrollWidth, innerWidth:g.innerWidth, overflowEls:g.overflowEls, tinyCount:g.tiny.length, tiny:g.tiny.slice(0,8), tapHighlight:g.tapHighlight, vh100:g.vh100Rules}, null, 1));
  await chrome.shot(`${SHOTS}/70-admin-375.png`);
  log("=== 分区药丸 ===");
  log(JSON.stringify(await chrome.js(`
    (()=>[...document.querySelectorAll('[role="tab"],nav button,[class*="sectionTab"],[class*="pill"]')].filter(b=>b.getBoundingClientRect().width>0)
      .map(b=>{const r=b.getBoundingClientRect();return{t:b.textContent.trim().slice(0,10),x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),sel:b.getAttribute('aria-selected')||b.getAttribute('aria-pressed')}}))()`), null, 1));
  log("=== 小于 44 的控件 ===");
  log(fmtTargets(await chrome.js(TARGETS_JS), {onlySmall:true}) || "  （无）");

  // 账号管理分区
  const acc = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button,[role="tab"],a')].find(x=>/账号|用户|成员/.test(x.textContent||'')&&x.getBoundingClientRect().width>0); if(!b) return null; const r=b.getBoundingClientRect(); return {t:b.textContent.trim(),x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  log("=== 切到:", JSON.stringify(acc));
  if(acc){ await chrome.tap(acc.x,acc.y); await sleep(900);
    await chrome.shot(`${SHOTS}/71-admin-375-users.png`);
    log("=== 行卡片 ===");
    log(JSON.stringify(await chrome.js(`
      (()=>{const rows=[...document.querySelectorAll('li,[class*="userRow"],[class*="row"]')].filter(e=>/@example.test/.test(e.textContent||'')&&e.getBoundingClientRect().height>40);
        return rows.slice(0,3).map(r=>{const b=r.getBoundingClientRect();
          return {h:Math.round(b.height),w:Math.round(b.width),top:Math.round(b.top),
            btns:[...r.querySelectorAll('button')].map(x=>{const q=x.getBoundingClientRect();return{t:(x.getAttribute('aria-label')||x.textContent||'').trim().slice(0,12),w:Math.round(q.width),h:Math.round(q.height),x:Math.round(q.left),small:q.width<44||q.height<44}})};});})()`), null, 1));
    // ⋯ 菜单
    const more = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/更多|⋯|操作/.test((x.getAttribute('aria-label')||x.textContent||''))&&x.getBoundingClientRect().width>0); if(!b) return null; b.scrollIntoView({block:'center'}); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),t:(b.getAttribute('aria-label')||b.textContent).trim().slice(0,20)};})()`);
    log("=== ⋯ 按钮:", JSON.stringify(more));
    if(more){ await chrome.tap(more.x,more.y); await sleep(600);
      log(JSON.stringify(await chrome.js(`
        (()=>{const m=document.querySelector('[role="menu"]'); if(!m) return null; const r=m.getBoundingClientRect();
          return {menu:{x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),bottom:Math.round(r.bottom)},innerHeight,
            clippedBelow: r.bottom>innerHeight, clippedAbove: r.top<0,
            items:[...m.querySelectorAll('[role="menuitem"]')].map(i=>{const q=i.getBoundingClientRect();return{t:i.textContent.trim().slice(0,12),h:Math.round(q.height),y:Math.round(q.top),inView:q.top>=0&&q.bottom<=innerHeight}})};})()`), null, 1));
      await chrome.shot(`${SHOTS}/72-admin-375-rowmenu.png`);
      await chrome.key("Escape"); await sleep(300);
    }
  }
  // 表单区（注册与名额 / 共享 AI）
  for (const name of ["注册","名额","共享 AI","AI"]) {
    const b = await chrome.js(`(()=>{const x=[...document.querySelectorAll('button,[role="tab"],a')].find(e=>e.textContent.trim().includes(${JSON.stringify(name)})&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>20); if(!x) return null; const r=x.getBoundingClientRect(); return {t:x.textContent.trim().slice(0,12),x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
    if(!b) continue;
    await chrome.tap(b.x,b.y); await sleep(900);
    const form = await chrome.js(`
      (()=>{const fields=[...document.querySelectorAll('input,select,textarea')].filter(e=>e.getBoundingClientRect().width>0)
        .map(e=>{const r=e.getBoundingClientRect();return{id:e.id||e.name||e.type,w:Math.round(r.width),h:Math.round(r.height),x:Math.round(r.left),y:Math.round(r.top)}});
        const cols=[...new Set(fields.map(f=>f.x))];
        return {section:${JSON.stringify(name)}, fieldCount:fields.length, distinctX:cols, singleColumn: cols.length<=2, fields:fields.slice(0,8), hOverflow: document.documentElement.scrollWidth>innerWidth};})()`);
    log(`=== 表单区「${b.t}」 ===`, JSON.stringify(form, null, 1));
    await chrome.shot(`${SHOTS}/73-admin-375-${name.replace(/\s/g,'')}.png`);
    break;
  }
  log("=== console errors ===", JSON.stringify(chrome.console_errors().slice(0,5)));
} finally { await chrome.close(); }
