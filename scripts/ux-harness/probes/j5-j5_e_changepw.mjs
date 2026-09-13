import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const EMAIL = "member-mustchange@example.test";
const OLD_PASS = "probe-pass-12345";
const NEW_PASS = "probe-new-pass-999";
const results = {};

const chrome = await Chrome.launch({ name: "j5-changepw", width: 1280, height: 900 });
try {
  await chrome.goto(`${BASE}/login`, "#auth-email");
  await chrome.type('#auth-email', EMAIL);
  await chrome.type('#auth-password', OLD_PASS);
  const t0 = Date.now();
  await chrome.click('button[type="submit"]');
  let switched = false, tSwitch = null, title = null, message = null, focusedId = null, currentPwPreserved = null;
  for (let i = 0; i < 150; i++) {
    const state = await chrome.js(`
      (() => ({
        title: document.getElementById('auth-title')?.textContent,
        msg: document.querySelector('[role="alert"],[role="status"]')?.textContent || null,
        activeId: document.activeElement?.id || null,
        pwValue: document.getElementById('auth-password')?.value || null,
        pathname: location.pathname,
      }))()
    `);
    if (state.title === '修改密码') { switched = true; tSwitch = Date.now(); title = state.title; message = state.msg; focusedId = state.activeId; currentPwPreserved = state.pwValue === OLD_PASS; break; }
    await new Promise((r) => setTimeout(r, 15));
  }
  results.switchToChangeMode = {
    pressToSwitch_ms: tSwitch ? tSwitch - t0 : null,
    switched, title, message, focusedFieldId: focusedId, currentPasswordFieldPreserved: currentPwPreserved,
  };
  await chrome.shot(`${OUT}/shots/e1-switched-to-change.png`);

  // Try mismatched new/confirm password -> expect local validation error, no network call
  chrome.reset_requests();
  await chrome.type('#auth-new-password', NEW_PASS);
  await chrome.type('#auth-confirm-password', NEW_PASS + 'x');
  const tMismatchSubmit = Date.now();
  await chrome.click('button[type="submit"]');
  let mismatchMsg = null, tMismatchMsg = null;
  for (let i = 0; i < 60; i++) {
    const txt = await chrome.js(`document.querySelector('[role="alert"],[role="status"]')?.textContent || null`);
    if (txt && txt.includes('不一致')) { mismatchMsg = txt; tMismatchMsg = Date.now(); break; }
    await new Promise((r) => setTimeout(r, 15));
  }
  results.mismatchValidation = {
    pressToMessage_ms: tMismatchMsg ? tMismatchMsg - tMismatchSubmit : null,
    messageText: mismatchMsg,
    networkCallsFired: chrome.requests().filter(r => r.method === 'POST').length,
  };
  await chrome.shot(`${OUT}/shots/e2-mismatch-error.png`);

  // Fix confirm field, submit for real -> should redirect to DEFAULT_NEXT "/"
  await chrome.js(`
    (() => {
      const el = document.getElementById('auth-confirm-password');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()
  `);
  await chrome.type('#auth-confirm-password', NEW_PASS);
  const tRealSubmit = Date.now();
  await chrome.click('button[type="submit"]');
  let tRedirected = null, finalPath = null;
  for (let i = 0; i < 150; i++) {
    const path = await chrome.js(`location.pathname`);
    if (path !== '/login') { tRedirected = Date.now(); finalPath = path; break; }
    await new Promise((r) => setTimeout(r, 15));
  }
  results.successfulChange = {
    pressToRedirect_ms: tRedirected ? tRedirected - tRealSubmit : null,
    finalPath,
  };
  await new Promise(r => setTimeout(r, 300));
  await chrome.shot(`${OUT}/shots/e3-after-change-redirect.png`);
  results.consoleErrors = chrome.console_errors();

  writeFileSync(`${OUT}/e-changepw.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await chrome.close();
}
