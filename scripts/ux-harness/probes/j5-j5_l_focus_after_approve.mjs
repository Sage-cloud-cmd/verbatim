import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};
const chrome = await Chrome.launch({ name: "j5-focus-approve", width: 1280, height: 900 });
try {
  await chrome.login('owner@example.test', 'probe-pass-12345', { baseUrl: BASE });
  await chrome.goto(`${BASE}/admin#users`, '[role="tablist"]');
  await new Promise(r => setTimeout(r, 400));

  const found = await chrome.js(`
    (() => {
      const items = [...document.querySelectorAll('li')];
      const row = items.find(li => li.textContent.includes('待审核') && li.querySelector('button'));
      if (!row) return null;
      const btn = [...row.querySelectorAll('button')].find(b => b.textContent.trim() === '批准');
      if (!btn) return null;
      btn.focus();
      return { email: row.querySelector('span')?.textContent, focused: document.activeElement === btn };
    })()
  `);
  results.foundPendingRow = found;

  await chrome.key(' '); // Space activates focused native button reliably
  await new Promise(r => setTimeout(r, 600));
  const focusAfter = await chrome.js(`({ tag: document.activeElement?.tagName, isBody: document.activeElement === document.body, text: document.activeElement?.textContent?.trim()?.slice(0,40) })`);
  results.focusAfterApprove = focusAfter;
  await chrome.shot(`${OUT}/shots/l1-focus-after-approve.png`);

  // also test disable -> revoke-sessions style buttons that are plain (not ConfirmAction) e.g. "停用" is itself a direct danger button, not a ConfirmAction!
  writeFileSync(`${OUT}/l-focus-after-approve.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally { await chrome.close(); }
