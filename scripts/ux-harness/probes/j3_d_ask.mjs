// J3-D：问答时间轴、输入框行为、错误出路
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const UID = "7c67b7cdc7074de880f99057cdd46e37";
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const setAI = (c, path) => c.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852${path}/v1', model:'mock-gpt'})); 'ok'`);
const asideText = c => c.js(`document.querySelector('[data-pane-role="aside"]').innerText`);

const chrome = await Chrome.launch({ name: "j3d", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await setAI(chrome, "/d4000");
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, "load");
  await sleep(900);
  await chrome.clickText("问 AI", { within: '[data-pane-role="aside"]' });
  await sleep(500);
  await chrome.shot(`${OUT}/D-ask-empty.png`);

  // 输入 → 发送时间轴
  await chrome.js(`(()=>{const t=document.querySelector('[data-pane-role="aside"] textarea'); t.focus(); return 'ok';})()`);
  await chrome.type('[data-pane-role="aside"] textarea', "这条视频的主线是什么？");
  const beforeSend = await chrome.js(`(()=>{
    const t=document.querySelector('[data-pane-role="aside"] textarea');
    return {value:t.value, rows:t.rows, h:t.style.height, focused:document.activeElement===t};
  })()`);
  log("发送前输入框：", JSON.stringify(beforeSend));

  chrome.reset_requests();
  await chrome.js(`
    window.__q={t0:performance.now(), marks:[]};
    const log_=document.querySelector('[data-pane-role="aside"] [role="log"]');
    window.__qObs=new MutationObserver(()=>{window.__q.marks.push([performance.now(), log_.innerText.length])});
    window.__qObs.observe(log_,{childList:true,subtree:true,characterData:true});
    'ok'`);
  await chrome.js(`window.__q.t0=performance.now(); 'ok'`);
  await chrome.key("Enter");
  await sleep(120);
  const at120 = await chrome.js(`(()=>{
    const pane=document.querySelector('[data-pane-role="aside"]');
    const t=pane.querySelector('textarea');
    return {log: pane.querySelector('[role="log"]').innerText.slice(-260), draft:t?t.value:null, focused:t?document.activeElement===t:null,
            sendBtn: [...pane.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(x=>/发送|回答/.test(x))};
  })()`);
  log("\n[+120ms]", JSON.stringify(at120, null, 1));
  await chrome.shot(`${OUT}/D-ask-pending.png`);

  const settled = await chrome.js(`(async()=>{
    const pane=document.querySelector('[data-pane-role="aside"]');
    for(let i=0;i<300;i++){
      const t=pane.querySelector('[role="log"]').innerText;
      if(t.includes('mock_ai')) return {ms:Math.round(performance.now()-window.__q.t0), tail:t.slice(-320)};
      await new Promise(r=>setTimeout(r,50));
    }
    return {timeout:true, tail:pane.innerText.slice(-400)};
  })()`);
  log("\n== 回答落地 ==", JSON.stringify(settled, null, 1));
  const marks = await chrome.js(`window.__q.marks.map(m=>[Math.round(m[0]-window.__q.t0), m[1]])`);
  log("log 区 DOM 变化（ms, 文本长度）：", JSON.stringify(marks));
  const after = await chrome.js(`(()=>{
    const pane=document.querySelector('[data-pane-role="aside"]');
    const t=pane.querySelector('textarea');
    const l=pane.querySelector('[role="log"]');
    return {draft:t.value, focused:document.activeElement===t, activeTag:document.activeElement.tagName,
            scrolledToBottom: Math.abs(l.scrollHeight-l.scrollTop-l.clientHeight)<8,
            stamps:[...l.querySelectorAll('button,a')].filter(b=>/^\d{1,2}:\d{2}/.test((b.textContent||'').trim())).map(b=>b.textContent.trim()),
            followups:[...l.querySelectorAll('button')].map(b=>b.textContent.trim()).slice(-6)};
  })()`);
  log("回答后：", JSON.stringify(after, null, 1));
  await chrome.shot(`${OUT}/D-ask-answered.png`);
  log("请求：", JSON.stringify(chrome.requests().filter(r=>r.url.includes('/api/')).map(r=>r.method+' '+r.url.replace(BASE,''))));

  // Shift+Enter 换行
  await chrome.js(`(()=>{const t=document.querySelector('[data-pane-role="aside"] textarea'); t.focus(); return 'ok';})()`);
  await chrome.type('[data-pane-role="aside"] textarea', "第一行");
  await chrome.key("Enter", 8); // shift
  await chrome.type('[data-pane-role="aside"] textarea', "第二行");
  const multiline = await chrome.js(`(()=>{const t=document.querySelector('[data-pane-role="aside"] textarea'); return {v:JSON.stringify(t.value), h:t.style.height};})()`);
  log("\nShift+Enter：", JSON.stringify(multiline));

  // 清空
  await chrome.js(`(()=>{const t=document.querySelector('[data-pane-role="aside"] textarea');
    const set=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    set.call(t,''); t.dispatchEvent(new Event('input',{bubbles:true})); return 'ok';})()`);
  await sleep(200);

  // ── 错误分支：429 ──
  await setAI(chrome, "/e429");
  await chrome.js(`(()=>{const t=document.querySelector('[data-pane-role="aside"] textarea'); t.focus(); return 'ok';})()`);
  await chrome.type('[data-pane-role="aside"] textarea', "限流会怎样？");
  chrome.reset_requests();
  await chrome.key("Enter");
  await sleep(3000);
  const err429 = await chrome.js(`(()=>{
    const pane=document.querySelector('[data-pane-role="aside"]');
    const t=pane.querySelector('textarea');
    const toasts=[...document.querySelectorAll('[class*="toast" i]')].map(n=>n.innerText.trim());
    return {draft:t.value, log:pane.querySelector('[role="log"]').innerText.slice(-260), toasts,
            actionsInToast:[...document.querySelectorAll('[class*="toast" i] button')].map(b=>b.textContent.trim())};
  })()`);
  log("\n== 429 ==", JSON.stringify(err429, null, 1));
  await chrome.shot(`${OUT}/D-err-429.png`);

  // ── 错误分支：401（上游 key 无效 → 502？）──
  await sleep(3500);
  await setAI(chrome, "/e401");
  await chrome.js(`(()=>{const t=document.querySelector('[data-pane-role="aside"] textarea');
    const set=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    set.call(t,''); t.dispatchEvent(new Event('input',{bubbles:true})); t.focus(); return 'ok';})()`);
  await chrome.type('[data-pane-role="aside"] textarea', "key 无效会怎样？");
  await chrome.key("Enter");
  await sleep(3000);
  const err401 = await chrome.js(`(()=>{
    const pane=document.querySelector('[data-pane-role="aside"]');
    return {draft:pane.querySelector('textarea').value,
            log:pane.querySelector('[role="log"]').innerText.slice(-260),
            toasts:[...document.querySelectorAll('[class*="toast" i]')].map(n=>n.innerText.trim())};
  })()`);
  log("\n== 上游 401 ==", JSON.stringify(err401, null, 1));
  await chrome.shot(`${OUT}/D-err-401.png`);

  // ── 无 AI 配置：转录检索兜底 ──
  await sleep(3500);
  await chrome.js(`Object.keys(localStorage).filter(k=>k.startsWith('vt_ai_config')).forEach(k=>localStorage.removeItem(k)); 'ok'`);
  await chrome.js(`(()=>{const t=document.querySelector('[data-pane-role="aside"] textarea');
    const set=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    set.call(t,''); t.dispatchEvent(new Event('input',{bubbles:true})); t.focus(); return 'ok';})()`);
  await chrome.type('[data-pane-role="aside"] textarea', "没有 AI 配置会怎样？");
  const t0 = Date.now();
  await chrome.key("Enter");
  await sleep(2500);
  const noAI = await chrome.js(`(()=>{
    const pane=document.querySelector('[data-pane-role="aside"]');
    return {log:pane.querySelector('[role="log"]').innerText.slice(-400),
            toasts:[...document.querySelectorAll('[class*="toast" i]')].map(n=>n.innerText.trim())};
  })()`);
  log("\n== 无 AI 配置 ==", JSON.stringify(noAI, null, 1), "wall", Date.now()-t0);
  await chrome.shot(`${OUT}/D-no-ai.png`);

  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally {
  await chrome.close();
}
