// J4-2 工作台手机端。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, TARGETS_JS, GLOBAL_JS, fmtTargets, mobileLogin } from "./j4_lib.mjs";
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = await Chrome.launch({ name: "j4-wb", width: 375, height: 812 });
try {
  await mobileLogin(chrome, "member-active-2@example.test", "probe-pass-12345");
  await chrome.goto(`${BASE}/`, "main");
  await sleep(1200);

  log("=== 全局 375x812 ===");
  log(JSON.stringify(await chrome.js(GLOBAL_JS), null, 1));

  const t = await chrome.js(TARGETS_JS);
  log("=== 命中框（全部，含 SMALL 标记）===");
  log(fmtTargets(t));

  await chrome.shot(`${SHOTS}/10-wb-375-top.png`);
  await chrome.shot(`${SHOTS}/10b-wb-375-full.png`, { fullPage: true });

  // 粘性元素
  log("=== position:sticky / fixed 元素 ===");
  log(JSON.stringify(await chrome.js(`
    (() => {
      const out=[];
      for (const el of document.querySelectorAll('*')) {
        const cs=getComputedStyle(el);
        if (cs.position==='sticky'||cs.position==='fixed') {
          const r=el.getBoundingClientRect();
          out.push({tag:el.tagName.toLowerCase(),cls:(typeof el.className==='string'?el.className:'').slice(0,50),pos:cs.position,top:Math.round(r.top),h:Math.round(r.height),z:cs.zIndex});
        }
      }
      return out;
    })()`), null, 1));

  // 输入框与开始转录按钮位置
  log("=== Composer 输入 + 主按钮 ===");
  log(JSON.stringify(await chrome.js(`
    (() => {
      const inp=document.querySelector('main input[type="text"], main input:not([type]), main textarea');
      const btns=[...document.querySelectorAll('button')].map(b=>({t:(b.textContent||'').trim(),r:b.getBoundingClientRect()}));
      const start=btns.find(b=>/开始转录|开始|转录/.test(b.t));
      return {
        input: inp?{top:Math.round(inp.getBoundingClientRect().top),h:Math.round(inp.getBoundingClientRect().height),w:Math.round(inp.getBoundingClientRect().width),ph:inp.placeholder}:null,
        start: start?{label:start.t,top:Math.round(start.r.top),bottom:Math.round(start.r.bottom),h:Math.round(start.r.height),w:Math.round(start.r.width),left:Math.round(start.r.left)}:null,
        innerHeight,
      };
    })()`)));

  // 筛选药丸折行
  log("=== 筛选药丸 ===");
  log(JSON.stringify(await chrome.js(`
    (() => {
      const tabs=[...document.querySelectorAll('[role="tab"],[role="radio"],button')].filter(b=>/全部|进行中|已完成|失败/.test((b.textContent||'').trim()) && (b.textContent||'').trim().length<8);
      return tabs.map(b=>{const r=b.getBoundingClientRect();return{t:b.textContent.trim(),x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height)}});
    })()`)));

  // 任务行
  log("=== 任务行 ===");
  log(JSON.stringify(await chrome.js(`
    (() => {
      const rows=[...document.querySelectorAll('[class*="row"],li,article')].filter(e=>e.querySelector('a[href*="/tasks/"]')||/tasks\\//.test(e.getAttribute('href')||''));
      return rows.slice(0,3).map(r=>{const b=r.getBoundingClientRect();
        const btns=[...r.querySelectorAll('button')].map(x=>{const q=x.getBoundingClientRect();return{l:(x.getAttribute('aria-label')||x.textContent||'').trim().slice(0,16),w:Math.round(q.width),h:Math.round(q.height),x:Math.round(q.left),y:Math.round(q.top)}});
        return {top:Math.round(b.top),h:Math.round(b.height),w:Math.round(b.width),btns};});
    })()`), null, 1));
  log("=== console errors ===", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
