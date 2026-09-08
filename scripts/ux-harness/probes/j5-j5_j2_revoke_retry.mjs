import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};
const chrome = await Chrome.launch({ name: "j5-revoke2", width: 1280, height: 900 });
try {
  await chrome.login('owner@example.test', 'probe-pass-12345', { baseUrl: BASE });
  await chrome.goto(`${BASE}/admin#access`, '[role="tablist"]');
  await new Promise(r => setTimeout(r, 400));
  const rect2 = await chrome.js(`
    (() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('确认撤销')); const r = b.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()
  `);
  await new Promise(r => setTimeout(r, 600)); // safely past 400ms armDwellMs
  const t0 = Date.now();
  await chrome.clickAt(rect2.x, rect2.y);
  let tDone = null, rowText = null;
  for (let i = 0; i < 150; i++) {
    const txt = await chrome.js(`
      (() => { const items=[...document.querySelectorAll('li')]; const row = items.find(li => li.textContent.includes('J5审计测试')); return row ? row.textContent : null; })()
    `);
    if (txt && txt.includes('已用完')) { rowText = txt; tDone = Date.now(); break; }
    await new Promise(r => setTimeout(r, 15));
  }
  results.revokeResult = { pressToUpdated_ms: tDone ? tDone - t0 : null, rowText };
  await chrome.shot(`${OUT}/shots/j3-after-revoke-retry.png`);
  writeFileSync(`${OUT}/j2-revoke-retry.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally { await chrome.close(); }
