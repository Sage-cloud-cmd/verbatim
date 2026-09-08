// J3-L：模板菜单关闭 / 429 冷却 / 笔记滚动位置 / tab 切换 CLS
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const UID = "7c67b7cdc7074de880f99057cdd46e37";
const A = '[data-pane-role="aside"]';
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const chrome = await Chrome.launch({ name: "j3l", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852/e429/v1', model:'mock-gpt'})); 'ok'`);
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, "load");
  await sleep(1200);

  // 笔记滚动位置：滚到底 → 切 tab → 回来
  const scroll = await chrome.js(`(async()=>{
    const body=document.querySelector('${A} [class*="panelBody"]');
    body.scrollTop = body.scrollHeight;
    await new Promise(r=>setTimeout(r,300));
    return {set: body.scrollTop, max: body.scrollHeight-body.clientHeight};
  })()`);
  await chrome.clickText("问 AI", { within: A });
  await sleep(400);
  await chrome.clickText("AI 笔记", { within: A });
  await sleep(700);
  const scrollBack = await chrome.js(`(()=>{const b=document.querySelector('${A} [class*="panelBody"]'); return {now:b.scrollTop, max:b.scrollHeight-b.clientHeight};})()`);
  log("笔记滚动位置：切走前=", JSON.stringify(scroll), " 回来后=", JSON.stringify(scrollBack));

  // tab 切换的布局位移（CLS）
  await chrome.js(`window.__cls=0; new PerformanceObserver(l=>{for(const e of l.getEntries()){ if(!e.hadRecentInput) window.__cls+=e.value; }}).observe({type:'layout-shift', buffered:true}); 'ok'`);
  for (const t of ["问 AI", "思维导图", "AI 笔记", "问 AI", "思维导图"]) { await chrome.clickText(t, { within: A }); await sleep(700); }
  log("五次 tab 切换累计 CLS：", await chrome.js(`Math.round(window.__cls*10000)/10000`));

  // 模板菜单：选完还开着吗
  await chrome.clickText("AI 笔记", { within: A });
  await sleep(600);
  const menuFlow = await chrome.js(`(async()=>{
    const pane=document.querySelector('${A}');
    const t=[...pane.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith('重新生成'));
    if(!t) return {noTrigger:true, btns:[...pane.querySelectorAll('button')].map(b=>b.textContent.trim()).slice(-6)};
    t.click(); await new Promise(r=>setTimeout(r,350));
    const menu=document.querySelector('[role="menu"]');
    const items=menu?[...menu.querySelectorAll('[role="menuitem"],[role="menuitemradio"]')]:[];
    const first=items[0];
    if(first){first.click(); await new Promise(r=>setTimeout(r,350));}
    const menu2=document.querySelector('[role="menu"]');
    return {opened:Boolean(menu), items:items.length, stillOpenAfterSelect:Boolean(menu2),
      panelAfter: pane.innerText.slice(-140)};
  })()`);
  log("\n重新生成菜单：", JSON.stringify(menuFlow, null, 1));
  await chrome.shot(`${OUT}/L-regen-confirm.png`);

  // 触发 429：确认覆盖 → 429 → 冷却期界面说了什么
  const rate = await chrome.js(`(async()=>{
    const pane=document.querySelector('${A}');
    const c=[...pane.querySelectorAll('button')].find(b=>/确认覆盖/.test(b.textContent));
    if(c){c.click();}
    await new Promise(r=>setTimeout(r,3000));
    const toasts=[...document.querySelectorAll('[class*="toast" i]')].map(n=>n.innerText.trim());
    const regen=[...pane.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith('重新生成'));
    return {clicked:Boolean(c), toasts, regenDisabled: regen?regen.disabled:null,
      regenTitle: regen?regen.getAttribute('title'):null,
      panelSaysCooldown: pane.innerText.includes('稍后') || pane.innerText.includes('冷却') || pane.innerText.includes('10 秒'),
      panelTail: pane.innerText.slice(-160)};
  })()`);
  log("\n429 之后：", JSON.stringify(rate, null, 1));
  await chrome.shot(`${OUT}/L-429-cooldown.png`);
  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
