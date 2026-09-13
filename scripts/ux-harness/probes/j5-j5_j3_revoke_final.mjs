import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};
const chrome = await Chrome.launch({ name: "j5-revoke3", width: 1280, height: 900 });
try {
  await chrome.login('owner@example.test', 'probe-pass-12345', { baseUrl: BASE });
  await chrome.goto(`${BASE}/admin#access`, '[role="tablist"]');
  await new Promise(r => setTimeout(r, 400));

  const armBtn = await chrome.js(`
    (() => {
      const items = [...document.querySelectorAll('li')];
      const row = items.find(li => li.textContent.includes('J5审计测试'));
      const btn = [...row.querySelectorAll('button')].find(b => b.textContent.trim() === '撤销');
      btn.scrollIntoView({block:'center'});
      const r = btn.getBoundingClientRect();
      return {x:r.left+r.width/2, y:r.top+r.height/2};
    })()
  `);
  await chrome.clickAt(armBtn.x, armBtn.y);
  await new Promise(r => setTimeout(r, 700)); // past armDwellMs 400ms
  const confirmBtn = await chrome.js(`
    (() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('确认撤销')); if(!b) return null; const r = b.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()
  `);
  results.confirmBtnFound = !!confirmBtn;
  const t0 = Date.now();
  await chrome.clickAt(confirmBtn.x, confirmBtn.y);
  let tDone = null, rowText = null;
  for (let i = 0; i < 150; i++) {
    const txt = await chrome.js(`
      (() => { const items=[...document.querySelectorAll('li')]; const row = items.find(li => li.textContent.includes('J5审计测试')); return row ? row.textContent : null; })()
    `);
    if (txt && txt.includes('已用完')) { rowText = txt; tDone = Date.now(); break; }
    await new Promise(r => setTimeout(r, 15));
  }
  results.revokeResult = { pressToUpdated_ms: tDone ? tDone - t0 : null, rowText };
  await chrome.shot(`${OUT}/shots/j4-after-revoke-final.png`);
  writeFileSync(`${OUT}/j3-revoke-final.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally { await chrome.close(); }
