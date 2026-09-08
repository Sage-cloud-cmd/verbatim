// J3-M：模板菜单/重新生成二次确认的步数 + 429 冷却提示
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const UID = "7c67b7cdc7074de880f99057cdd46e37";
const A = '[data-pane-role="aside"]';
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const snap = c => c.js(`(()=>{const m=document.querySelector('[role="menu"]'); const p=document.querySelector('${A}');
  const j=t=>t.split(String.fromCharCode(10)).join(' / ');
  return {menuOpen:Boolean(m), menuText:m?j(m.innerText).slice(0,120):null, tail:j(p.innerText.slice(-90))};})()`);

const chrome = await Chrome.launch({ name: "j3m", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852/e429/v1', model:'mock-gpt'})); 'ok'`);
  await chrome.goto(`${BASE}/tasks/seed-mm-rich`, "load");
  await sleep(1200);

  log("步 0：", JSON.stringify(await snap(chrome)));
  await chrome.clickText("重新生成", { within: A });
  await sleep(400);
  log("步 1（点重新生成）：", JSON.stringify(await snap(chrome)));
  await chrome.shot(`${OUT}/M-regen-menu.png`);
  const box = await chrome.js(`(()=>{const it=[...document.querySelectorAll('[role="menuitem"],[role="menuitemradio"]')].find(x=>x.textContent.includes('会议纪要')); if(!it) return null; const r=it.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)};})()`);
  log("菜单项坐标：", JSON.stringify(box));
  await chrome.clickAt(box.x, box.y);
  await sleep(400);
  log("步 2（选会议纪要）：", JSON.stringify(await snap(chrome)));
  await chrome.shot(`${OUT}/M-regen-armed.png`);
  const cbox = await chrome.js(`(()=>{const b=[...document.querySelectorAll('${A} button')].find(x=>/确认覆盖/.test(x.textContent)); if(!b) return null; const r=b.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2), t:b.textContent.trim()};})()`);
  log("确认按钮：", JSON.stringify(cbox));
  if (cbox) await chrome.clickAt(cbox.x, cbox.y);
  await sleep(3500);
  const after = await chrome.js(`(()=>{const p=document.querySelector('${A}');
    const regen=[...p.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith('重新生成'));
    return {toasts:[...document.querySelectorAll('[class*="toast" i]')].map(n=>n.innerText.trim()),
      regenDisabled: regen?regen.disabled:null, regenText: regen?regen.textContent.trim():null,
      panelMentionsWait: ['稍后','冷却','秒后','排满'].some(w=>p.innerText.includes(w)),
      tail:p.innerText.slice(-120).split(String.fromCharCode(10)).join(' / ')};})()`);
  log("步 3（确认覆盖 → 429）：", JSON.stringify(after, null, 1));
  await chrome.shot(`${OUT}/M-429.png`);
  // 冷却期内再点
  await chrome.clickText("重新生成", { within: A }).catch(e=>log("再点失败：", String(e).slice(0,60)));
  await sleep(500);
  log("冷却期内再点：", JSON.stringify(await snap(chrome)));
  await sleep(9000);
  const afterCool = await chrome.js(`(()=>{const p=document.querySelector('${A}');
    const regen=[...p.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith('重新生成'));
    return {regenDisabled: regen?regen.disabled:null};})()`);
  log("10 秒后：", JSON.stringify(afterCool));
  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
