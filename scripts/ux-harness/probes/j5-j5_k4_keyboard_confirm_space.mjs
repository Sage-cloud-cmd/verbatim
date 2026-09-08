import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};
const chrome = await Chrome.launch({ name: "j5-kbd-confirm3", width: 1280, height: 900 });
try {
  await chrome.login('owner@example.test', 'probe-pass-12345', { baseUrl: BASE });
  await chrome.goto(`${BASE}/admin#users`, '[role="tablist"]');
  await new Promise(r => setTimeout(r, 400));
  await chrome.js(`
    (() => {
      const items = [...document.querySelectorAll('li')];
      const row = items.find(li => li.textContent.includes('member-active-2@example.test'));
      row.querySelector('[aria-label*="更多操作"]').focus();
    })()
  `);
  await chrome.key('Enter');
  await new Promise(r => setTimeout(r, 200));
  for (let i = 0; i < 8; i++) {
    await chrome.key('ArrowDown');
    await new Promise(r => setTimeout(r, 80));
    const txt = await chrome.js(`document.activeElement ? document.activeElement.textContent.trim() : null`);
    if (txt && txt.includes('重置密码')) break;
  }
  await chrome.key('Enter'); // select+arm via Radix's own handler (works)
  await new Promise(r => setTimeout(r, 700)); // past dwell
  const t0 = Date.now();
  await chrome.key(' '); // Space to activate the native <button> (CDP-Enter limitation workaround)
  let tShown = null;
  for (let i = 0; i < 150; i++) {
    const has = await chrome.js(`!!document.querySelector('code')`);
    if (has) { tShown = Date.now(); break; }
    await new Promise(r => setTimeout(r, 15));
  }
  results.confirmedViaKeyboardSpace = { pressToShown_ms: tShown ? tShown - t0 : null, shown: !!tShown };
  await chrome.shot(`${OUT}/shots/k4-confirmed-via-space.png`);
  // focus after success: where does it land?
  const focusAfter = await chrome.js(`({ tag: document.activeElement?.tagName, text: document.activeElement?.textContent?.trim()?.slice(0,30) })`);
  results.focusAfterConfirm = focusAfter;
  writeFileSync(`${OUT}/k4-keyboard-confirm-space.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally { await chrome.close(); }
