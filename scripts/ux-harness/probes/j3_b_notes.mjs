// J3-B：笔记生成全链路（真实 AI via lvh.me mock, 3s 延迟）
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const UID = "7c67b7cdc7074de880f99057cdd46e37";
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const chrome = await Chrome.launch({ name: "j3b", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });

  // ── 1) 先量「从详情页去配置 AI」要几步（无 AI 状态下的出路）──
  await chrome.goto(`${BASE}/tasks/seed-mm-chapters`, "load");
  await sleep(700);
  const menuProbe = await chrome.js(`(()=>{
    const btns=[...document.querySelectorAll('header button, header a')].map(b=>({t:(b.textContent||'').trim().slice(0,20), al:b.getAttribute('aria-label')}));
    return btns;
  })()`);
  log("详情页顶栏按钮：", JSON.stringify(menuProbe));

  // ── 2) 配置个人 AI（模拟用户在工作台弹窗里填完）──
  await chrome.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852/d3000/v1', model:'mock-gpt'})); 'ok'`);
  // 关键问题：配置完回到详情页要不要刷新？先不刷新，看提示还在不在
  const beforeReload = await chrome.js(`document.querySelector('[data-pane-role="aside"]').innerText`);
  log("\n[配置后未刷新] 笔记 tab 文案:\n" + beforeReload);

  await chrome.goto(`${BASE}/tasks/seed-mm-chapters`, "load");
  await sleep(900);
  const afterReload = await chrome.js(`document.querySelector('[data-pane-role="aside"]').innerText`);
  log("\n[配置后刷新] 笔记 tab 文案:\n" + afterReload);

  // ── 3) 模板选择步数 ──
  await chrome.js(`window.__ev=[]; document.addEventListener('pointerdown',e=>window.__ev.push(['pd',performance.now(),(e.target.textContent||'').trim().slice(0,14)]),true); 'ok'`);
  const t0 = await chrome.js(`window.__t0=performance.now(); 'ok'`);
  await chrome.clickText("模板：通用", { within: '[data-pane-role="aside"]' });
  await sleep(350);
  const menuOpen = await chrome.js(`(()=>{
    const m=document.querySelector('[role="menu"],[data-radix-menu-content],[data-slot="menu"]');
    return m? {text:m.innerText, items:[...m.querySelectorAll('[role="menuitem"],[role="menuitemradio"]')].length} : {none:true, body:document.body.innerText.slice(-400)};
  })()`);
  log("\n== 模板菜单 ==", JSON.stringify(menuOpen, null, 1));
  await chrome.shot(`${OUT}/B-template-menu.png`);
  await chrome.key("Escape");
  await sleep(250);

  // ── 4) 生成笔记：按下 → 首次界面变化 → 最终态 ──
  chrome.reset_requests();
  await chrome.js(`
    window.__gen={marks:[], t0:0};
    const aside=document.querySelector('[data-pane-role="aside"]');
    window.__genObs=new MutationObserver(()=>{window.__gen.marks.push([performance.now(), aside.innerText.slice(0,60)])});
    window.__genObs.observe(aside,{childList:true,subtree:true,characterData:true});
    'ok'`);
  await chrome.js(`window.__gen.t0=performance.now(); 'ok'`);
  const clickAt = Date.now();
  await chrome.clickText("生成笔记", { within: '[data-pane-role="aside"]' });
  // 200ms 时截一张：等待态长什么样
  await sleep(220);
  await chrome.shot(`${OUT}/B-generating-220ms.png`);
  const at220 = await chrome.js(`document.querySelector('[data-pane-role="aside"]').innerText.slice(0,300)`);
  log("\n[+220ms] 界面:\n" + at220);
  await sleep(1200);
  await chrome.shot(`${OUT}/B-generating-1400ms.png`);
  // 等最终态
  const settled = await chrome.js(`(async()=>{
    for(let i=0;i<200;i++){
      const t=document.querySelector('[data-pane-role="aside"]').innerText;
      if(t.includes('依据') && t.includes('句转录生成')) return {ms:performance.now()-window.__gen.t0, text:t.slice(0,200)};
      await new Promise(r=>setTimeout(r,60));
    }
    return {timeout:true, text:document.querySelector('[data-pane-role="aside"]').innerText.slice(0,300)};
  })()`);
  log("\n== 生成落定 ==", JSON.stringify(settled, null, 1));
  log("wall ms", Date.now() - clickAt);
  const marks = await chrome.js(`window.__gen.marks.slice(0,6).map(m=>[Math.round((m[0]-window.__gen.t0)*10)/10, m[1]])`);
  log("前几次 DOM 变化：", JSON.stringify(marks));
  log("请求：", JSON.stringify(chrome.requests().filter(r=>r.url.includes('/api/')).map(r=>r.method+' '+r.url.replace(BASE,''))));
  await chrome.shot(`${OUT}/B-notes-ready.png`);

  // 生成后焦点与滚动
  const post = await chrome.js(`(()=>{
    const a=document.activeElement;
    const pane=document.querySelector('[data-pane-role="aside"]');
    const body=pane.querySelector('[class*="panelBody"]')||pane;
    return {active: a? a.tagName+'.'+(a.className||'').slice(0,40)+' | '+(a.textContent||'').trim().slice(0,20) : null,
            scrollTop: body.scrollTop, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight};
  })()`);
  log("\n生成后焦点/滚动：", JSON.stringify(post));

  // toast?
  const toast = await chrome.js(`(()=>{const t=[...document.querySelectorAll('[role="status"],[role="alert"],[class*="toast" i],[data-sonner-toast],[aria-live]')].map(n=>({cls:(n.className||'').toString().slice(0,50), t:n.innerText.trim().slice(0,120)})).filter(x=>x.t); return t;})()`);
  log("toast/status：", JSON.stringify(toast, null, 1));

  // ── 5) 正文渲染：表格 / 时间戳 / 点击 seek 延迟 ──
  const render = await chrome.js(`(()=>{
    const pane=document.querySelector('[data-pane-role="aside"]');
    return {
      tables: pane.querySelectorAll('table').length,
      tableScrollable: [...pane.querySelectorAll('table')].map(t=>{const p=t.parentElement; return {ow:getComputedStyle(p).overflowX, w:t.scrollWidth, cw:p.clientWidth};}),
      stamps: [...pane.querySelectorAll('button,[role="button"],a')].filter(b=>/^\\d{1,2}:\\d{2}/.test((b.textContent||'').trim())).map(b=>(b.textContent||'').trim()),
      h2: [...pane.querySelectorAll('h2,h3,h4')].map(h=>h.textContent.trim().slice(0,30)),
    };
  })()`);
  log("\n正文渲染：", JSON.stringify(render, null, 1));

  // 时间戳点击 → 播放器 currentTime 变化耗时
  const seekProbe = await chrome.js(`(async()=>{
    const pane=document.querySelector('[data-pane-role="aside"]');
    const btn=[...pane.querySelectorAll('button,[role="button"],a')].find(b=>/^\\d{1,2}:\\d{2}/.test((b.textContent||'').trim()));
    if(!btn) return {none:true};
    const v=document.querySelector('video,audio');
    const before=v?v.currentTime:null;
    const t0=performance.now();
    btn.click();
    for(let i=0;i<120;i++){
      const now=v?v.currentTime:null;
      if(v && Math.abs((now||0)-(before||0))>0.4) return {label:btn.textContent.trim(), ms:Math.round(performance.now()-t0), before, after:now};
      await new Promise(r=>setTimeout(r,16));
    }
    return {label:btn.textContent.trim(), timeout:true, before, after:v?v.currentTime:null, hasMedia:Boolean(v)};
  })()`);
  log("时间戳 seek：", JSON.stringify(seekProbe));

  // ── 6) 编辑：进入/保存/取消步数 + Cmd+Enter ──
  chrome.reset_requests();
  await chrome.js(`window.__e={t0:performance.now()}; 'ok'`);
  await chrome.clickText("编辑", { within: '[data-pane-role="aside"]' });
  await sleep(400);
  const editor = await chrome.js(`(()=>{
    const pane=document.querySelector('[data-pane-role="aside"]');
    const ta=pane.querySelector('textarea');
    return {hasTextarea:Boolean(ta), focused: document.activeElement===ta, selStart: ta?ta.selectionStart:null,
            len: ta?ta.value.length:0, ms: Math.round(performance.now()-window.__e.t0),
            buttons:[...pane.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(Boolean),
            text: pane.innerText.slice(0,260)};
  })()`);
  log("\n== 进入编辑 ==", JSON.stringify(editor, null, 1));
  await chrome.shot(`${OUT}/B-editing.png`);

  // 打一个字，再 Cmd+Enter 保存
  await chrome.js(`(()=>{const ta=document.querySelector('[data-pane-role="aside"] textarea'); ta.focus(); ta.setSelectionRange(0,0); return 'ok';})()`);
  await chrome.js(`window.__s={t0:0}; 'ok'`);
  await chrome.type('[data-pane-role="aside"] textarea', "审计追加一行。\n");
  await chrome.js(`window.__s.t0=performance.now(); 'ok'`);
  await chrome.key("Enter", 4); // meta
  await sleep(2500);
  const saved = await chrome.js(`(()=>{
    const pane=document.querySelector('[data-pane-role="aside"]');
    return {stillEditing: Boolean(pane.querySelector('textarea')), text: pane.innerText.slice(0,200)};
  })()`);
  log("Cmd+Enter 保存后：", JSON.stringify(saved, null, 1));
  log("保存请求：", JSON.stringify(chrome.requests().filter(r=>r.url.includes('/api/')).map(r=>r.method+' '+r.url.replace(BASE,''))));
  await chrome.shot(`${OUT}/B-after-save.png`);

  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally {
  await chrome.close();
}
