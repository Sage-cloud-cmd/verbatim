// J4-5 五个弹窗在 375 下。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, TARGETS_JS, fmtTargets, mobileLogin } from "./j4_lib.mjs";
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MEASURE = `
(() => {
  const d=document.querySelector('[role="dialog"]'); if(!d) return null;
  const r=d.getBoundingClientRect(); const cs=getComputedStyle(d);
  const close=d.querySelector('button[aria-label*="关闭"],button[class*="close"]');
  const cr=close?close.getBoundingClientRect():null;
  let chit=null;
  if(close){ const pb=close.querySelector(':scope > *'); const before=getComputedStyle(close,'::before');
    chit={before_inset:before.inset, w:cr.width, h:cr.height}; }
  const foot=d.querySelector('[class*="footer"]');
  const fr=foot?foot.getBoundingClientRect():null;
  const btns=[...d.querySelectorAll('button,a[href],input,select,textarea,[role="tab"],[role="radio"]')].map(b=>{
    const q=b.getBoundingClientRect(); return {t:(b.getAttribute('aria-label')||b.textContent||b.placeholder||b.type||'').trim().slice(0,20),
      w:Math.round(q.width*10)/10,h:Math.round(q.height*10)/10,x:Math.round(q.left),y:Math.round(q.top),
      small:q.width<44||q.height<44, inView:q.top>=0&&q.bottom<=innerHeight};
  });
  return {
    box:{x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),bottom:Math.round(r.bottom)},
    innerWidth,innerHeight, maxH:cs.maxHeight, width:cs.width, radius:cs.borderRadius,
    fullscreenish: r.width>=innerWidth-4 && r.height>=innerHeight-4,
    bottomSheet: Math.abs(r.bottom-innerHeight)<4,
    overflowsViewport: r.bottom>innerHeight || r.top<0,
    closeHit: chit,
    footer: fr?{top:Math.round(fr.top),bottom:Math.round(fr.bottom),inView:fr.bottom<=innerHeight}:null,
    bodyScrollable: (()=>{const b=d.querySelector('[class*="bodyArea"]'); return b?{h:Math.round(b.getBoundingClientRect().height),sh:b.scrollHeight,scrolls:b.scrollHeight>b.clientHeight+1}:null})(),
    controls: btns,
  };
})()`;

const chrome = await Chrome.launch({ name: "j4-dlg", width: 375, height: 812 });
try {
  await mobileLogin(chrome, "member-active-2@example.test", "probe-pass-12345");
  await chrome.goto(`${BASE}/`, "main");
  await sleep(1000);

  const names = ["录音转录", "粘贴字幕导入", "AI 设置", "数据与空间", "浏览器扩展"];
  for (const [i, name] of names.entries()) {
    // 打开头像菜单
    const av = await chrome.js(`(()=>{const b=document.querySelector('button[aria-label="账号与设置"]'); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
    await chrome.tap(av.x, av.y);
    await sleep(450);
    if (i === 0) {
      log("=== 头像菜单 ===", JSON.stringify(await chrome.js(`
        (()=>{const m=document.querySelector('[role="menu"]'); if(!m) return null; const r=m.getBoundingClientRect();
          return {x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),bottom:Math.round(r.bottom),innerHeight,
            items:[...m.querySelectorAll('[role="menuitem"]')].map(it=>{const q=it.getBoundingClientRect();return{t:it.textContent.trim().slice(0,16),w:Math.round(q.width),h:Math.round(q.height),y:Math.round(q.top),inView:q.bottom<=innerHeight}})};})()`), null, 1));
      await chrome.shot(`${SHOTS}/20-wb-375-avatar-menu.png`);
    }
    const item = await chrome.js(`
      (()=>{const items=[...document.querySelectorAll('[role="menuitem"]')];
        const it=items.find(x=>x.textContent.includes(${JSON.stringify(name)}));
        if(!it) return null; const r=it.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),t:it.textContent.trim()};})()`);
    if (!item) { log(`!! 菜单里找不到 ${name}`); await chrome.key("Escape"); await sleep(200); continue; }
    await chrome.tap(item.x, item.y);
    await sleep(700);
    log(`=== 弹窗 ${name} @375x812 ===`);
    log(JSON.stringify(await chrome.js(MEASURE), null, 1));
    await chrome.shot(`${SHOTS}/2${i + 1}-dlg-${i}-375.png`);
    // 软键盘态
    await chrome.viewport(375, 512, true, true); await sleep(400);
    log(`--- ${name} + 软键盘(512) ---`, JSON.stringify(await chrome.js(`
      (()=>{const d=document.querySelector('[role="dialog"]'); if(!d) return null; const r=d.getBoundingClientRect();
        const f=d.querySelector('[class*="footer"]'); const fr=f?f.getBoundingClientRect():null;
        return {top:Math.round(r.top),bottom:Math.round(r.bottom),h:Math.round(r.height),innerHeight,
          overflows:r.bottom>innerHeight||r.top<0, footerInView: fr?fr.bottom<=innerHeight:null, footerBottom: fr?Math.round(fr.bottom):null};})()`)));
    await chrome.shot(`${SHOTS}/2${i + 1}b-dlg-${i}-375-kb.png`);
    await chrome.viewport(375, 812, true, true); await sleep(200);
    await chrome.key("Escape"); await sleep(400);
  }
  log("=== console errors ===", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
