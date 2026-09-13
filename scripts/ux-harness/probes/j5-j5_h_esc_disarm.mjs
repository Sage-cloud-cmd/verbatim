import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};

const chrome = await Chrome.launch({ name: "j5-esc", width: 1280, height: 900 });
try {
  await chrome.login('owner@example.test', 'probe-pass-12345', { baseUrl: BASE });
  await chrome.goto(`${BASE}/admin#users`, '[role="tablist"]');
  await new Promise(r => setTimeout(r, 300));

  const moreBtn = await chrome.js(`
    (() => {
      const rows = [...document.querySelectorAll('li')];
      const row = rows.find(li => li.textContent.includes('member-active-1@example.test'));
      if (!row) return null;
      const btn = row.querySelector('[aria-label*="更多操作"]');
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width/2, y: r.top + r.height/2 };
    })()
  `);
  results.moreBtnFound = moreBtn;
  await chrome.clickAt(moreBtn.x, moreBtn.y);
  await new Promise(r => setTimeout(r, 200));
  const resetItem = await chrome.js(`
    (() => {
      const items = [...document.querySelectorAll('[role="menuitem"]')];
      const el = items.find(e => e.textContent.includes('重置密码'));
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width/2, y: r.top + r.height/2 };
    })()
  `);
  await chrome.clickAt(resetItem.x, resetItem.y);
  await new Promise(r => setTimeout(r, 250));
  const armedState = await chrome.js(`
    (() => {
      const confirmBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('确认重置'));
      const moreBtnStillThere = !!document.querySelector('[aria-label*="更多操作"]');
      return { confirmVisible: !!confirmBtn, moreBtnVisible: moreBtnStillThere };
    })()
  `);
  results.armedState = armedState;
  await chrome.shot(`${OUT}/shots/h1-armed-before-esc.png`);

  await chrome.key('Escape');
  await new Promise(r => setTimeout(r, 250));
  const afterEscState = await chrome.js(`
    (() => {
      const confirmBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('确认重置'));
      const moreBtnBack = !!document.querySelector('[aria-label*="更多操作"]');
      const approveOrDisableBtns = [...document.querySelectorAll('button')].filter(b => ['停用','批准','恢复启用'].includes(b.textContent.trim())).length;
      return { confirmStillVisible: !!confirmBtn, moreBtnBack, normalActionButtonCount: approveOrDisableBtns };
    })()
  `);
  results.afterEscState = afterEscState;
  await chrome.shot(`${OUT}/shots/h2-after-esc.png`);

  // Also test: click-outside disarm
  await chrome.clickAt(moreBtn.x, moreBtn.y);
  await new Promise(r => setTimeout(r, 200));
  const resetItem2 = await chrome.js(`
    (() => {
      const items = [...document.querySelectorAll('[role="menuitem"]')];
      const el = items.find(e => e.textContent.includes('重置密码'));
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width/2, y: r.top + r.height/2 };
    })()
  `);
  await chrome.clickAt(resetItem2.x, resetItem2.y);
  await new Promise(r => setTimeout(r, 250));
  // click far away (empty area)
  await chrome.clickAt(640, 30);
  await new Promise(r => setTimeout(r, 250));
  const afterOutsideClick = await chrome.js(`
    (() => {
      const confirmBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('确认重置'));
      return { confirmStillVisible: !!confirmBtn };
    })()
  `);
  results.afterOutsideClick = afterOutsideClick;

  writeFileSync(`${OUT}/h-esc-disarm.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await chrome.close();
}
