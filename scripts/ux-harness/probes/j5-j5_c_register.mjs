import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};

const chrome = await Chrome.launch({ name: "j5-register", width: 1280, height: 900 });
try {
  // --- Step count: default /login -> click 注册 tab ---
  await chrome.goto(`${BASE}/login`, "#auth-email");
  const beforeTab = await chrome.js(`document.getElementById('auth-tab-register').getAttribute('aria-selected')`);
  await chrome.click('#auth-tab-register');
  await new Promise((r) => setTimeout(r, 100));
  const afterTab = await chrome.js(`document.getElementById('auth-tab-register').getAttribute('aria-selected')`);
  const hasInviteField = await chrome.js(`!!document.getElementById('auth-invite')`);
  results.tabSwitch = { clicks: 1, beforeSelected: beforeTab, afterSelected: afterTab, inviteFieldPresent: hasInviteField };
  await chrome.shot(`${OUT}/shots/c1-register-tab.png`);

  // --- Empty submit: native validation should block, no request ---
  chrome.reset_requests();
  await chrome.click('button[type="submit"]');
  await new Promise((r) => setTimeout(r, 200));
  const stillOnLogin = await chrome.js(`location.pathname`);
  results.emptySubmitBlocked = {
    stillOnLoginPath: stillOnLogin === "/login",
    requestsFired: chrome.requests().filter(r => r.method === 'POST').length,
  };

  // --- Register with invalid/nonexistent invite code: check preview debounce timing ---
  await chrome.type('#auth-email', `probe-noinvite-${Date.now()}@example.test`);
  await chrome.type('#auth-password', 'probe-pass-12345');
  const tType = Date.now();
  await chrome.type('#auth-invite', 'not-a-real-code-xyz');
  let tPreview = null, previewText = null;
  for (let i = 0; i < 60; i++) {
    const txt = await chrome.js(`
      (() => {
        const hint = document.querySelector('.mono')?.closest ? null : null;
        const el = [...document.querySelectorAll('span')].find(s => s.textContent.includes('邀请码无效') || s.textContent.includes('邀请码有效'));
        return el ? el.textContent : null;
      })()
    `);
    if (txt) { previewText = txt; tPreview = Date.now(); break; }
    await new Promise((r) => setTimeout(r, 15));
  }
  results.invalidInvitePreview = { debounceToPreview_ms: tPreview ? tPreview - tType : null, previewText };
  await chrome.shot(`${OUT}/shots/c2-invalid-invite-preview.png`);

  // clear invite, submit without invite -> "已提交申请"
  await chrome.js(`document.getElementById('auth-invite').value = ''`);
  // React controlled input: need to set via native setter + input event, or just click+key backspace repeatedly.
  await chrome.js(`
    (() => {
      const el = document.getElementById('auth-invite');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()
  `);
  await new Promise((r) => setTimeout(r, 50));
  const tSubmit = Date.now();
  await chrome.click('button[type="submit"]');
  let tMsg = null, msgText = null;
  for (let i = 0; i < 150; i++) {
    const txt = await chrome.js(`
      (() => { const el = document.querySelector('[role="status"], [role="alert"]'); return el ? el.textContent : null; })()
    `);
    if (txt) { msgText = txt; tMsg = Date.now(); break; }
    await new Promise((r) => setTimeout(r, 15));
  }
  const pathAfterSubmit = await chrome.js(`location.pathname`);
  const formCleared = await chrome.js(`document.getElementById('auth-email').value`);
  results.registerNoInvite = {
    pressToMessage_ms: tMsg ? tMsg - tSubmit : null,
    messageText: msgText,
    stayedOnLoginPath: pathAfterSubmit === "/login",
    emailFieldClearedAfter: formCleared === "",
  };
  await chrome.shot(`${OUT}/shots/c3-register-submitted.png`);

  writeFileSync(`${OUT}/c-register.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await chrome.close();
}
