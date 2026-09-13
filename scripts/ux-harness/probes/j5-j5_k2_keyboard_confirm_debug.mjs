import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8874";
const chrome = await Chrome.launch({ name: "j5-kbd-confirm2", width: 1280, height: 900 });
try {
  await chrome.login('owner@example.test', 'probe-pass-12345', { baseUrl: BASE });
  await chrome.goto(`${BASE}/admin#users`, '[role="tablist"]');
  await new Promise(r => setTimeout(r, 400));
  await chrome.js(`
    (() => {
      const items = [...document.querySelectorAll('li')];
      const row = items.find(li => li.textContent.includes('member-active-2@example.test'));
      const btn = row.querySelector('[aria-label*="更多操作"]');
      btn.focus();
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
  await chrome.key('Enter');
  await new Promise(r => setTimeout(r, 800)); // well past dwell, single wait, no intervening quick-enter this time
  const pre = await chrome.js(`
    (() => {
      const active = document.activeElement;
      return { tag: active?.tagName, text: active?.textContent?.trim(), hasFocusVisible: document.activeElement === document.querySelector('button[class*="danger"]') };
    })()
  `);
  console.log("pre-confirm state:", JSON.stringify(pre));
  await chrome.key('Enter');
  await new Promise(r => setTimeout(r, 600));
  const post = await chrome.js(`
    (() => ({ hasCode: !!document.querySelector('code'), btnText: [...document.querySelectorAll('button')].find(b=>b.textContent.includes('确认重置')||b.textContent.includes('重置密码'))?.textContent }))()
  `);
  console.log("post-confirm state:", JSON.stringify(post));
} finally { await chrome.close(); }
