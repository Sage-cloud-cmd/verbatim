// J3-J：生成过程中切 tab 再回来（同步路径 & 后台路径）
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const UID = "7c67b7cdc7074de880f99057cdd46e37";
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const A = '[data-pane-role="aside"]';
const setAI = (c, p) => c.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852${p}/v1', model:'mock-gpt'})); 'ok'`);
const text = c => c.js(`document.querySelector('${A}').innerText.replace(/\\n+/g,' | ').slice(0,180)`);

const chrome = await Chrome.launch({ name: "j3j", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });

  // ── 同步路径（48 句，AI 9 秒）──
  await setAI(chrome, "/d9000");
  await chrome.goto(`${BASE}/tasks/seed-mm-chapters`, "load");
  await sleep(1000);
  log("生成前：", await text(chrome));
  await chrome.js(`(()=>{const b=[...document.querySelectorAll('${A} button')].find(x=>x.textContent.trim()==='生成笔记'); b.click(); return 'ok';})()`);
  await sleep(500);
  log("[同步] +0.5s 停留在笔记 tab：", await text(chrome));
  await chrome.clickText("问 AI", { within: A });
  await sleep(2500);
  await chrome.clickText("AI 笔记", { within: A });
  await sleep(600);
  log("[同步] 切走 2.5s 再回来（此时服务端还在生成）：", await text(chrome));
  await chrome.shot(`${OUT}/J-sync-return.png`);
  // 此刻界面是否又给了「生成笔记」按钮（会不会重复触发）
  const canRegen = await chrome.js(`(()=>{const b=[...document.querySelectorAll('${A} button')].find(x=>x.textContent.trim()==='生成笔记'); return b? {present:true, disabled:b.disabled} : {present:false};})()`);
  log("[同步] 回来后还有没有「生成笔记」按钮：", JSON.stringify(canRegen));
  await sleep(9000);
  log("[同步] 最终：", await text(chrome));

  // ── 后台路径（400 句）──
  await setAI(chrome, "/d3000");
  await chrome.goto(`${BASE}/tasks/probe-long-notes`, "load");
  await sleep(1200);
  await chrome.js(`(()=>{const b=[...document.querySelectorAll('${A} button')].find(x=>x.textContent.trim()==='生成笔记'); b.click(); return 'ok';})()`);
  await sleep(2000);
  log("\n[后台] +2s：", await text(chrome));
  await chrome.clickText("思维导图", { within: A });
  const bg = [];
  for (const at of [2000, 5000, 9000, 13000]) {
    await sleep(at - (bg.at(-1)?.at ?? 0));
    bg.push({ at, ...(await chrome.js(`(()=>({toasts:[...document.querySelectorAll('[class*="toast" i]')].map(n=>n.innerText.trim())}))()`)) });
  }
  log("[后台] 切到思维导图期间 toast：", JSON.stringify(bg));
  await chrome.clickText("AI 笔记", { within: A });
  await sleep(1000);
  log("[后台] 回到笔记 tab：", await text(chrome));
  await chrome.shot(`${OUT}/J-bg-return.png`);
  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); }
