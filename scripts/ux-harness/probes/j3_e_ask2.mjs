// J3-E：Shift+Enter / IME / 长等待 / 滚动 / 时间戳 seek / 多轮 / 连点
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const UID = "7c67b7cdc7074de880f99057cdd46e37";
const log = (...a) => { console.log(...a); };
process.stdout.write("");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TA = '[data-pane-role="aside"] textarea';

async function realKey(c, key, code, vk, mods = 0, text) {
  const base = { key, code, modifiers: mods, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  await c.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, ...(text ? { text } : {}) });
  await c.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

const chrome = await Chrome.launch({ name: "j3e", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852/d9000/v1', model:'mock-gpt'})); 'ok'`);
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, "load");
  await sleep(900);
  await chrome.clickText("问 AI", { within: '[data-pane-role="aside"]' });
  await sleep(400);
  log("STEP: loaded ask tab");
  await sleep(300);

  log("STEP: shift-enter");
  // ── Shift+Enter 真按键 ──
  await chrome.js(`document.querySelector('${TA}').focus(); 'ok'`);
  await chrome.type(TA, "第一行");
  await realKey(chrome, "Enter", "Enter", 13, 8, "\r");
  await chrome.type(TA, "第二行");
  const ml = await chrome.js(`(()=>{const t=document.querySelector('${TA}'); return {v:JSON.stringify(t.value), h:t.style.height, hint:document.querySelector('[data-pane-role="aside"] [class*="composerHint"]')?.textContent};})()`);
  log("Shift+Enter（真按键）：", JSON.stringify(ml));

  log("STEP: ime");
  // ── IME 组字期间 Enter 不发送 ──
  await chrome.js(`(()=>{const t=document.querySelector('${TA}');
    const set=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    set.call(t,''); t.dispatchEvent(new Event('input',{bubbles:true})); t.focus(); return 'ok';})()`);
  const imeResult = await chrome.js(`(()=>{
    const t=document.querySelector('${TA}');
    t.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    const set=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    set.call(t,'ni hao'); t.dispatchEvent(new Event('input',{bubbles:true}));
    const ev=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,isComposing:true, keyCode:229});
    t.dispatchEvent(ev);
    return {sent: document.querySelector('[data-pane-role="aside"] [role="log"]').innerText.includes('ni hao'), value:t.value};
  })()`);
  log("IME 组字中按 Enter：", JSON.stringify(imeResult));
  await chrome.js(`(()=>{const t=document.querySelector('${TA}');
    t.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
    const set=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    set.call(t,''); t.dispatchEvent(new Event('input',{bubbles:true})); return 'ok';})()`);

  log("STEP: long wait");
  // ── 长等待（9s）：等待态有没有变化 / 能不能取消 ──
  await chrome.js(`document.querySelector('${TA}').focus(); 'ok'`);
  await chrome.type(TA, "长等待时界面会怎样？");
  await chrome.js(`window.__w={t0:performance.now()}; 'ok'`);
  await chrome.key("Enter");
  const waitSnaps = [];
  for (const at of [200, 2000, 5000, 9000, 11500]) {
    await sleep(at - (waitSnaps.at(-1)?.at ?? 0));
    const s = await chrome.js(`(()=>{
      const pane=document.querySelector('[data-pane-role="aside"]');
      const l=pane.querySelector('[role="log"]');
      return {pending:l.innerText.slice(-150),
        btns:[...pane.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(Boolean).slice(-4),
        anyCancel: pane.innerText.includes('取消') || pane.innerText.includes('停止')};
    })()`);
    waitSnaps.push({ at, ...s });
  }
  log("\n== 12 秒等待期间 ==");
  for (const s of waitSnaps) log(`${s.at}ms cancel=${s.anyCancel} btns=${JSON.stringify(s.btns)} | ${s.pending.replace(/\n/g,' / ')}`);
  await chrome.shot(`${OUT}/E-long-wait.png`);

  await chrome.js(`(async()=>{const l=document.querySelector('[data-pane-role="aside"] [role="log"]');
    for(let i=0;i<200;i++){ if(l.innerText.includes('mock_ai')) return 'ok'; await new Promise(r=>setTimeout(r,80)); } return 'timeout';})()`);
  await sleep(900);
  const scrollAfter = await chrome.js(`(()=>{const l=document.querySelector('[data-pane-role="aside"] [role="log"]');
    return {gap: Math.round(l.scrollHeight-l.scrollTop-l.clientHeight), sh:l.scrollHeight, ct:l.clientHeight};})()`);
  log("\n回答后滚动到底距离：", JSON.stringify(scrollAfter));

  log("STEP: seek");
  // ── 回答里的时间戳点击 seek ──
  const seek = await chrome.js(`(async()=>{
    const l=document.querySelector('[data-pane-role="aside"] [role="log"]');
    const btn=[...l.querySelectorAll('button,a')].find(b=>/^[0-9]{1,2}:[0-9]{2}$/.test((b.textContent||'').trim()));
    if(!btn) return {none:true, all:[...l.querySelectorAll('button')].map(b=>b.textContent.trim()).slice(0,12)};
    const v=document.querySelector('video,audio'); const before=v?v.currentTime:null;
    const t0=performance.now(); btn.click();
    for(let i=0;i<120;i++){ if(v && Math.abs(v.currentTime-before)>0.4) return {label:btn.textContent.trim(), ms:Math.round(performance.now()-t0), before, after:v.currentTime};
      await new Promise(r=>setTimeout(r,16)); }
    return {label:btn.textContent.trim(), timeout:true, hasMedia:Boolean(v)};
  })()`);
  log("问答内时间戳 seek：", JSON.stringify(seek));

  log("STEP: turn2");
  // ── 多轮上下文（第二问）──
  await chrome.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852/d1000/v1', model:'mock-gpt'})); 'ok'`);
  await chrome.js(`document.querySelector('${TA}').focus(); 'ok'`);
  await chrome.type(TA, "第二问：接着上一问说。");
  chrome.reset_requests();
  await chrome.key("Enter");
  await sleep(2500);
  const turn2 = await chrome.js(`(()=>{const l=document.querySelector('[data-pane-role="aside"] [role="log"]');
    return {turns: l.querySelectorAll('article').length, tail:l.innerText.slice(-160)};})()`);
  log("\n第二问：", JSON.stringify(turn2));
  const bodies = chrome.requests().filter(r=>r.url.includes('/questions'));
  log("第二问请求：", JSON.stringify(bodies.map(r=>({m:r.method, u:r.url.replace(BASE,''), body:(r.postData||'').slice(0,200)}))));

  log("STEP: doubleclick");
  // ── 连点两次发送只发一条 ──
  await chrome.js(`document.querySelector('${TA}').focus(); 'ok'`);
  await chrome.type(TA, "连点测试");
  chrome.reset_requests();
  await chrome.key("Enter");
  await chrome.key("Enter");
  await chrome.key("Enter");
  await sleep(2500);
  log("连点 3 次 Enter → questions 请求数：", chrome.requests().filter(r=>r.url.includes('/questions')).length);

  // ── 线程条：新建对话 / 切换 ──
  const threads = await chrome.js(`(()=>{const bar=document.querySelector('[data-pane-role="aside"]');
    return bar.innerText.split(String.fromCharCode(10)).slice(0,14);})()`);
  log("\n线程条文案：", JSON.stringify(threads));
  await chrome.shot(`${OUT}/E-threads.png`);
  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally {
  await chrome.close();
}
