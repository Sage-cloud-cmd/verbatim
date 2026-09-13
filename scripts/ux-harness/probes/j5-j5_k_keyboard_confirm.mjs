import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};
const chrome = await Chrome.launch({ name: "j5-kbd-confirm", width: 1280, height: 900 });
try {
  await chrome.login('owner@example.test', 'probe-pass-12345', { baseUrl: BASE });
  await chrome.goto(`${BASE}/admin#users`, '[role="tablist"]');
  await new Promise(r => setTimeout(r, 400));

  // focus the "更多操作" button for member-active-2 (a different account than earlier tests, to avoid admin-role reset restriction)
  const focused = await chrome.js(`
    (() => {
      const items = [...document.querySelectorAll('li')];
      const row = items.find(li => li.textContent.includes('member-active-2@example.test'));
      const btn = row ? row.querySelector('[aria-label*="更多操作"]') : null;
      if (!btn) return null;
      btn.focus();
      return document.activeElement.getAttribute('aria-label');
    })()
  `);
  results.focusedMoreBtn = focused;

  // Enter to open the menu
  await chrome.key('Enter');
  await new Promise(r => setTimeout(r, 200));
  const menuOpenState = await chrome.js(`
    (() => {
      const active = document.activeElement;
      return { activeRole: active ? active.getAttribute('role') : null, activeText: active ? active.textContent.trim() : null };
    })()
  `);
  results.afterEnterOpen = menuOpenState;
  await chrome.shot(`${OUT}/shots/k1-menu-opened-keyboard.png`);

  // ArrowDown repeatedly to reach 重置密码, tracking each stop
  const stops = [];
  for (let i = 0; i < 8; i++) {
    await chrome.key('ArrowDown');
    await new Promise(r => setTimeout(r, 80));
    const txt = await chrome.js(`document.activeElement ? document.activeElement.textContent.trim() : null`);
    stops.push(txt);
    if (txt && txt.includes('重置密码')) break;
  }
  results.arrowDownStops = stops;

  // Enter to select 重置密码 -> should arm the ConfirmAction and focus it
  await chrome.key('Enter');
  await new Promise(r => setTimeout(r, 300));
  const afterSelect = await chrome.js(`
    (() => {
      const active = document.activeElement;
      return { activeText: active ? active.textContent.trim() : null, tag: active ? active.tagName : null };
    })()
  `);
  results.afterSelectResetItem = afterSelect;
  await chrome.shot(`${OUT}/shots/k2-armed-via-keyboard.png`);

  // Press Enter immediately (within dwell) -> should be swallowed
  await chrome.key('Enter');
  await new Promise(r => setTimeout(r, 150));
  const stillArmedQuick = await chrome.js(`
    (() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('确认重置')); return !!b; })()
  `);
  results.stillArmedAfterQuickEnter = stillArmedQuick;

  // wait past dwell, then Enter for real
  await new Promise(r => setTimeout(r, 500));
  const t0 = Date.now();
  await chrome.key('Enter');
  let tempShown = false, tShown = null;
  for (let i = 0; i < 150; i++) {
    const has = await chrome.js(`!!document.querySelector('code')`);
    if (has) { tempShown = true; tShown = Date.now(); break; }
    await new Promise(r => setTimeout(r, 15));
  }
  results.confirmedViaKeyboard = { pressToShown_ms: tShown ? tShown - t0 : null, tempPasswordShown: tempShown };
  await chrome.shot(`${OUT}/shots/k3-confirmed-via-keyboard.png`);

  writeFileSync(`${OUT}/k-keyboard-confirm.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally { await chrome.close(); }
