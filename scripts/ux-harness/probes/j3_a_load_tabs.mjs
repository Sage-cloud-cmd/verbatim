// J3-A：AI 工作区首屏 + 三 tab 切换 + 无 AI 配置下的三处提示
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const log = (...a) => console.log(...a);

const chrome = await Chrome.launch({ name: "j3a", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  // 清掉可能存在的个人 AI 配置，确保「无 AI」分支
  await chrome.js(`Object.keys(localStorage).filter(k=>k.startsWith('vt_ai_config')).forEach(k=>localStorage.removeItem(k)); 'cleared'`);

  for (const [tid, name] of [["seed-mm-rich", "rich"], ["seed-mm-chapters", "chapters"]]) {
    chrome.reset_requests();
    const t0 = Date.now();
    await chrome.goto(`${BASE}/tasks/${tid}`, "load");
    // 等右栏出现内容
    const wait = await chrome.js(`(async()=>{
      const t0=performance.now();
      const start=performance.timing.navigationStart;
      let firstPaintText=null, ready=null;
      for(let i=0;i<200;i++){
        const aside=document.querySelector('[data-pane-role="aside"]');
        if(aside && firstPaintText===null && aside.textContent.trim().length>0) firstPaintText=performance.now();
        const body=document.querySelector('[data-pane-role="aside"] h3, [data-pane-role="aside"] article');
        if(body){ ready=performance.now(); break; }
        await new Promise(r=>setTimeout(r,20));
      }
      return {firstPaintText, ready, nav: performance.getEntriesByType('navigation')[0]?.duration};
    })()`);
    log(`\n== ${name} (${tid}) 首屏 ==`, JSON.stringify(wait));
    log("wall ms", Date.now() - t0);
    const reqs = chrome.requests().filter(r => r.url.includes("/api/"));
    log("api requests:", reqs.map(r => r.method + " " + r.url.replace(BASE, "")).join("\n  "));
    await chrome.shot(`${OUT}/A-first-${name}.png`);
  }

  // ── tab 切换计时 ──
  const tabInfo = await chrome.js(`(()=>{
    const tabs=[...document.querySelectorAll('[data-pane-role="aside"] [role="tab"]')];
    return tabs.map(t=>({label:t.textContent.trim(), sel:t.getAttribute('aria-selected'), rect:t.getBoundingClientRect()}));
  })()`);
  log("\n== tabs ==", JSON.stringify(tabInfo, null, 1));

  // 记录每次切换：pointerdown→首次DOM变化，click→内容出现，以及请求数
  const measure = await chrome.js(`window.__vt = {marks:[]};
    (()=>{
      const aside=document.querySelector('[data-pane-role="aside"]');
      const obs=new MutationObserver(()=>{ window.__vt.marks.push(performance.now()); });
      obs.observe(aside,{childList:true,subtree:true,characterData:true});
      window.__vtObs=obs; return 'ok';
    })()`);
  log("observer", measure);

  async function switchTo(label) {
    chrome.reset_requests();
    await chrome.js(`window.__vt.marks=[]; window.__vt.t0=performance.now(); 'ok'`);
    await chrome.clickText(label, { within: '[data-pane-role="aside"]' });
    await new Promise(r => setTimeout(r, 600));
    const r = await chrome.js(`(()=>{
      const m=window.__vt.marks; const t0=window.__vt.t0;
      const aside=document.querySelector('[data-pane-role="aside"]');
      return {first: m.length? Math.round((m[0]-t0)*10)/10 : null,
              last: m.length? Math.round((m[m.length-1]-t0)*10)/10 : null,
              count: m.length,
              text: aside.innerText.slice(0,220)};
    })()`);
    const reqs = chrome.requests().filter(x => x.url.includes("/api/"));
    log(`\n-- 切到「${label}」--`, JSON.stringify({ ...r, reqs: reqs.map(x => x.method + " " + x.url.replace(BASE, "")) }, null, 1));
  }

  await switchTo("问 AI");
  await chrome.shot(`${OUT}/A-tab-ask.png`);
  await switchTo("思维导图");
  await chrome.shot(`${OUT}/A-tab-mindmap.png`);
  await switchTo("AI 笔记");
  await chrome.shot(`${OUT}/A-tab-notes.png`);
  await switchTo("问 AI");

  // 空 AI 配置下三处提示的文案
  const texts = {};
  for (const [label, key] of [["AI 笔记", "notes"], ["问 AI", "ask"], ["思维导图", "mindmap"]]) {
    await chrome.clickText(label, { within: '[data-pane-role="aside"]' });
    await new Promise(r => setTimeout(r, 500));
    texts[key] = await chrome.js(`document.querySelector('[data-pane-role="aside"]').innerText`);
  }
  log("\n== 无 AI 配置下三个 tab 的文案 ==");
  for (const k of Object.keys(texts)) log(`\n[${k}]\n${texts[k]}`);

  log("\nconsole errors:", JSON.stringify(chrome.console_errors()));
} finally {
  await chrome.close();
}
