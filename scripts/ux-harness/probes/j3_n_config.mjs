// J3-N：从「本站没有可用的 AI」到配置好，要几步；回来要不要刷新；模板 radio 菜单是否自动关
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const A = '[data-pane-role="aside"]';
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const chrome = await Chrome.launch({ name: "j3n", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.js(`Object.keys(localStorage).filter(k=>k.startsWith('vt_ai_config')).forEach(k=>localStorage.removeItem(k)); 'ok'`);
  await chrome.goto(`${BASE}/tasks/seed-mm-chapters`, "load");
  await sleep(1100);
  log("详情页笔记 tab：", (await chrome.js(`document.querySelector('${A}').innerText`)).split(String.fromCharCode(10)).join(' | '));

  // 模板 radio 菜单：选完是否自动关
  await chrome.clickText("模板：通用", { within: A });
  await sleep(400);
  const box = await chrome.js(`(()=>{const it=[...document.querySelectorAll('[role="menuitemradio"]')].find(x=>x.textContent.includes('学习笔记')); const r=it.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);
  await chrome.clickAt(box.x, box.y);
  await sleep(400);
  const menuState = await chrome.js(`(()=>({open:Boolean(document.querySelector('[role="menu"]')), trigger:[...document.querySelectorAll('${A} button')].map(b=>b.textContent.trim()).find(t=>t.startsWith('模板'))}))()`);
  log("模板菜单选完之后：", JSON.stringify(menuState));
  await chrome.key("Escape"); await sleep(300);

  // 从详情页找去配置 AI 的路
  const pathProbe = await chrome.js(`(()=>{
    const p=document.querySelector('${A}');
    const words=['AI 设置','去配置','设置','配置'];
    return {inPanel: words.filter(w=>p.innerText.includes(w)),
      links:[...p.querySelectorAll('a')].map(a=>a.getAttribute('href'))};
  })()`);
  log("笔记面板里有没有「去配置」出路：", JSON.stringify(pathProbe));

  // 真走一遍：回工作台 → 账号菜单 → AI 设置 → 填 → 保存
  let clicks = 0;
  await chrome.click('a[aria-label="返回工作台"]'); clicks++;
  await sleep(1200);
  log("回工作台后 URL：", await chrome.js(`location.pathname`));
  // 顶栏账号菜单
  const menuBtn = await chrome.js(`(()=>{const b=[...document.querySelectorAll('header button')].find(x=>(x.getAttribute('aria-label')||'').includes('账号')||(x.getAttribute('aria-haspopup'))); return b? {label:b.getAttribute('aria-label'), txt:b.textContent.trim()} : null;})()`);
  log("工作台顶栏菜单按钮：", JSON.stringify(menuBtn));
  const mb = await chrome.js(`(()=>{const b=[...document.querySelectorAll('header button')].find(x=>(x.getAttribute('aria-label')||'').includes('账号')||x.getAttribute('aria-haspopup')); const r=b.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);
  await chrome.clickAt(mb.x, mb.y); clicks++;
  await sleep(500);
  const ai = await chrome.js(`(()=>{const it=[...document.querySelectorAll('[role="menuitem"]')].find(x=>x.textContent.includes('AI 设置')); if(!it) return null; const r=it.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);
  log("菜单里 AI 设置：", JSON.stringify(ai));
  await chrome.clickAt(ai.x, ai.y); clicks++;
  await sleep(600);
  await chrome.shot(`${OUT}/N-ai-dialog.png`);
  const dlg = await chrome.js(`(()=>{const d=document.querySelector('[role="dialog"]'); return d? {text:d.innerText.split(String.fromCharCode(10)).join(' | ').slice(0,320), inputs:[...d.querySelectorAll('input')].map(i=>i.getAttribute('placeholder')||i.type)} : null;})()`);
  log("AI 设置弹窗：", JSON.stringify(dlg, null, 1));
  // 填三个字段
  const ids = await chrome.js(`(()=>[...document.querySelectorAll('[role="dialog"] input')].map((i,n)=>({n, ph:i.placeholder, id:i.id})))()`);
  log("字段：", JSON.stringify(ids));
  await chrome.js(`(()=>{const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
    const ins=[...document.querySelectorAll('[role="dialog"] input')];
    const vals=['http://lvh.me:8852/v1','mock-gpt','sk-mock-probe'];
    ins.forEach((el,i)=>{ if(vals[i]!==undefined){ set.call(el, vals[i]); el.dispatchEvent(new Event('input',{bubbles:true})); }});
    return 'ok';})()`);
  const sb = await chrome.js(`(()=>{const b=[...document.querySelectorAll('[role="dialog"] button')].find(x=>x.textContent.trim()==='保存'); const r=b.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);
  await chrome.clickAt(sb.x, sb.y); clicks++;
  await sleep(1000);
  log("保存后弹窗还在吗：", await chrome.js(`Boolean(document.querySelector('[role="dialog"]'))`), " 总点击数（不含填写）：", clicks);
  log("toast：", JSON.stringify(await chrome.js(`[...document.querySelectorAll('[class*="toast" i]')].map(n=>n.innerText.trim())`)));

  // 浏览器后退回详情页：提示还在不在
  await chrome.js(`history.back(); 'ok'`); clicks++;
  await sleep(2000);
  const back = await chrome.js(`(()=>({url:location.pathname, panel:(document.querySelector('${A}')||{innerText:''}).innerText.split(String.fromCharCode(10)).join(' | ').slice(0,220)}))()`);
  log("\n后退回详情页：", JSON.stringify(back));
  await chrome.shot(`${OUT}/N-back-to-detail.png`);
  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
