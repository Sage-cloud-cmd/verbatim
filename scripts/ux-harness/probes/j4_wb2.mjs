// J4-2b 工作台：抖音链接死胡同 / 上传路径 / ⋯菜单 / 搜索 / 滚动 / toast / 键盘
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, TARGETS_JS, fmtTargets, mobileLogin } from "./j4_lib.mjs";
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = await Chrome.launch({ name: "j4-wb2", width: 375, height: 812 });
try {
  await mobileLogin(chrome, "member-active-2@example.test", "probe-pass-12345");
  await chrome.goto(`${BASE}/`, "main");
  await sleep(1000);

  // --- 文件输入 accept / capture ---
  log("=== file input ===", JSON.stringify(await chrome.js(`
    (() => { const f=document.querySelector('input[type=file]');
      return f?{accept:f.accept,capture:f.getAttribute('capture'),multiple:f.multiple}:null; })()`)));

  // --- 粘贴抖音链接 ---
  await chrome.type('input[aria-label="视频链接"]', "https://www.douyin.com/video/7300000000000000000");
  await sleep(400);
  const dy = await chrome.js(`
    (() => {
      const notice=document.querySelector('#composer-block');
      const hint=document.querySelector('#composer-hint');
      const btn=[...document.querySelectorAll('button')].find(b=>/开始转录/.test(b.textContent||''));
      const r=hint?hint.getBoundingClientRect():null;
      return {
        blockNotice: notice?notice.textContent.trim():null,
        hint: hint?hint.textContent.trim():null,
        hintHasLink: hint? hint.querySelectorAll('a,button').length : 0,
        noticeHasAction: notice? notice.querySelectorAll('a,button').length : 0,
        submitDisabled: btn?btn.disabled:null,
        hintTop: r?Math.round(r.top):null, hintH: r?Math.round(r.height):null,
      };
    })()`);
  log("=== 抖音链接 ===", JSON.stringify(dy, null, 1));
  await chrome.shot(`${SHOTS}/11-wb-375-douyin-deadend.png`);

  // YouTube
  await chrome.js(`(()=>{const i=document.querySelector('input[aria-label="视频链接"]'); const s=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; s.call(i,''); i.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await chrome.type('input[aria-label="视频链接"]', "https://youtu.be/abc12345678");
  await sleep(400);
  log("=== YouTube 链接 ===", JSON.stringify(await chrome.js(`
    (()=>{const n=document.querySelector('#composer-block');const h=document.querySelector('#composer-hint');
      return {block:n?n.textContent.trim():null, hint:h?h.textContent.trim():null, actions:(n?n.querySelectorAll('a,button').length:0)+(h?h.querySelectorAll('a,button').length:0)};})()`)));
  await chrome.shot(`${SHOTS}/12-wb-375-youtube-deadend.png`);

  // 清空
  await chrome.js(`(()=>{const i=document.querySelector('input[aria-label="视频链接"]'); const s=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; s.call(i,''); i.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await sleep(200);

  // --- 软键盘：输入框聚焦时主按钮位置 ---
  await chrome.viewport(375, 512, true, true);
  await chrome.js(`document.querySelector('input[aria-label="视频链接"]').focus()`);
  await sleep(300);
  log("=== 软键盘 375x512 工作台 ===", JSON.stringify(await chrome.js(`
    (() => { const b=[...document.querySelectorAll('button')].find(x=>/开始转录/.test(x.textContent||''));
      const r=b.getBoundingClientRect(); const i=document.activeElement.getBoundingClientRect();
      return {startTop:Math.round(r.top),startBottom:Math.round(r.bottom),inView:r.bottom<=innerHeight,innerHeight,
              inputTop:Math.round(i.top),inputBottom:Math.round(i.bottom),inputInView:i.bottom<=innerHeight,scrollY:Math.round(scrollY)};})()`)));
  await chrome.shot(`${SHOTS}/13-wb-375-keyboard.png`);
  await chrome.viewport(375, 812, true, true);
  await sleep(200);

  // --- 触摸滚动：列表被粘性顶栏遮挡多少 ---
  await chrome.swipe({ x: 187, y: 700 }, { x: 187, y: 200 }, { steps: 12, pauseMs: 12 });
  await sleep(500);
  log("=== 滚动后 ===", JSON.stringify(await chrome.js(`
    (() => { const h=document.querySelector('header'); const hr=h.getBoundingClientRect();
      const rows=[...document.querySelectorAll('a[href*="/tasks/"]')].map(a=>{const r=a.getBoundingClientRect();return {t:a.textContent.trim().slice(0,14),top:Math.round(r.top),bottom:Math.round(r.bottom)}});
      const covered=rows.filter(r=>r.top < hr.bottom && r.bottom > hr.top);
      return {scrollY:Math.round(scrollY), headerTop:Math.round(hr.top), headerBottom:Math.round(hr.bottom), coveredByHeader: covered};})()`)));
  await chrome.shot(`${SHOTS}/14-wb-375-scrolled.png`);

  // --- ⋯ 菜单 ---
  await chrome.js(`scrollTo(0,0)`); await sleep(400);
  const more = await chrome.js(`
    (() => { const b=[...document.querySelectorAll('button')].find(x=>/更多操作/.test(x.getAttribute('aria-label')||''));
      if(!b) return null; b.scrollIntoView({block:'center'}); const r=b.getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),w:r.width,h:r.height}; })()`);
  log("=== ⋯ 按钮 ===", JSON.stringify(more));
  await chrome.tap(more.x, more.y);
  await sleep(500);
  const menu = await chrome.js(`
    (() => { const m=document.querySelector('[role="menu"]'); if(!m) return null; const r=m.getBoundingClientRect();
      const items=[...m.querySelectorAll('[role="menuitem"]')].map(i=>{const q=i.getBoundingClientRect();return{t:i.textContent.trim(),w:Math.round(q.width),h:Math.round(q.height),x:Math.round(q.left),y:Math.round(q.top),inView:q.bottom<=innerHeight&&q.top>=0}});
      return {menu:{x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),right:Math.round(r.right)},innerWidth,innerHeight,items};})()`);
  log("=== ⋯ 菜单 ===", JSON.stringify(menu, null, 1));
  await chrome.shot(`${SHOTS}/15-wb-375-rowmenu.png`);
  await chrome.key("Escape"); await sleep(300);

  // --- 搜索弹层 ---
  const sBtn = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/搜索/.test(x.getAttribute('aria-label')||x.textContent||'')); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  await chrome.tap(sBtn.x, sBtn.y);
  await sleep(600);
  log("=== 搜索弹层 ===", JSON.stringify(await chrome.js(`
    (() => { const d=document.querySelector('[role="dialog"]'); if(!d) return null; const r=d.getBoundingClientRect();
      const cs=getComputedStyle(d);
      return {x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height),bottom:Math.round(r.bottom),innerWidth,innerHeight,
              maxW:cs.maxWidth,maxH:cs.maxHeight,pos:cs.position,radius:cs.borderRadius,
              inputH: (()=>{const i=d.querySelector('input');return i?Math.round(i.getBoundingClientRect().height):null})(),
              focus: document.activeElement.tagName+'#'+document.activeElement.id};})()`), null, 1));
  await chrome.shot(`${SHOTS}/16-wb-375-search.png`);
  // 搜索 + 软键盘
  await chrome.viewport(375, 512, true, true); await sleep(400);
  log("=== 搜索 + 软键盘 ===", JSON.stringify(await chrome.js(`
    (() => { const d=document.querySelector('[role="dialog"]'); const r=d.getBoundingClientRect();
      return {top:Math.round(r.top),bottom:Math.round(r.bottom),h:Math.round(r.height),innerHeight,overflow:r.bottom>innerHeight};})()`)));
  await chrome.shot(`${SHOTS}/17-wb-375-search-keyboard.png`);
  await chrome.viewport(375, 812, true, true);
  await chrome.key("Escape"); await sleep(300);

  // --- toast 位置 ---
  await chrome.js(`(()=>{const i=document.querySelector('input[aria-label="视频链接"]'); i.focus();})()`);
  const startBtn = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/开始转录/.test(x.textContent||'')); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  await chrome.tap(startBtn.x, startBtn.y);
  await sleep(700);
  log("=== toast ===", JSON.stringify(await chrome.js(`
    (() => { const v=document.querySelector('[class*="viewport"]'); if(!v) return null; const r=v.getBoundingClientRect();
      const cs=getComputedStyle(v);
      const items=[...v.children].map(c=>{const q=c.getBoundingClientRect();return{t:c.textContent.trim().slice(0,40),x:Math.round(q.left),y:Math.round(q.top),w:Math.round(q.width),h:Math.round(q.height),bottom:Math.round(q.bottom)}});
      return {viewport:{x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height)},cssBottom:cs.bottom,cssRight:cs.right,cssLeft:cs.left,innerHeight,innerWidth,items};})()`), null, 1));
  await chrome.shot(`${SHOTS}/18-wb-375-toast.png`);

  log("=== console errors ===", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
