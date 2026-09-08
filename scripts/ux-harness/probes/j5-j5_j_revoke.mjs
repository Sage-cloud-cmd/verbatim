import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};
const chrome = await Chrome.launch({ name: "j5-revoke", width: 1280, height: 900 });
try {
  await chrome.login('owner@example.test', 'probe-pass-12345', { baseUrl: BASE });
  await chrome.goto(`${BASE}/admin#access`, '[role="tablist"]');
  await new Promise(r => setTimeout(r, 400));

  // scroll to the invite row with our label, then click 撤销 via chrome.click-like manual scroll+click
  const box = await chrome.js(`
    (() => {
      const items = [...document.querySelectorAll('li')];
      const row = items.find(li => li.textContent.includes('J5审计测试'));
      if (!row) return null;
      const btn = [...row.querySelectorAll('button')].find(b => b.textContent.trim() === '撤销');
      if (!btn) return null;
      btn.scrollIntoView({ block: 'center' });
      return true;
    })()
  `);
  await new Promise(r => setTimeout(r, 200));
  const rect = await chrome.js(`
    (() => {
      const items = [...document.querySelectorAll('li')];
      const row = items.find(li => li.textContent.includes('J5审计测试'));
      const btn = [...row.querySelectorAll('button')].find(b => b.textContent.trim() === '撤销');
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width/2, y: r.top + r.height/2, viewportH: window.innerHeight };
    })()
  `);
  results.revokeBtnRect = rect;
  await chrome.clickAt(rect.x, rect.y);
  await new Promise(r => setTimeout(r, 250));
  await chrome.shot(`${OUT}/shots/j1-revoke-armed.png`);
  const armedTxt = await chrome.js(`
    (() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('确认撤销')); return b ? b.textContent : null; })()
  `);
  results.armedText = armedTxt;
  if (armedTxt) {
    const rect2 = await chrome.js(`
      (() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('确认撤销')); const r = b.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()
    `);
    const t0 = Date.now();
    await chrome.clickAt(rect2.x, rect2.y);
    let tDone = null, stateText = null;
    for (let i = 0; i < 150; i++) {
      const txt = await chrome.js(`
        (() => { const items=[...document.querySelectorAll('li')]; const row = items.find(li => li.textContent.includes('J5审计测试')); return row ? row.textContent : null; })()
      `);
      if (txt && (txt.includes('已用完') || txt.includes('可用 0'))) { stateText = txt; tDone = Date.now(); break; }
      await new Promise(r => setTimeout(r, 15));
    }
    results.revokeResult = { pressToUpdated_ms: tDone ? tDone - t0 : null, rowText: stateText };
  }
  await chrome.shot(`${OUT}/shots/j2-after-revoke.png`);
  writeFileSync(`${OUT}/j-revoke.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await chrome.close();
}
