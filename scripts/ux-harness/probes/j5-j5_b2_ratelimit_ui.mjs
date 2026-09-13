import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};

const chrome = await Chrome.launch({ name: "j5-ratelimit", width: 1280, height: 900 });
try {
  await chrome.goto(`${BASE}/login`, "#auth-email");
  await chrome.type("#auth-email", "member-active-1@example.test");
  await chrome.type("#auth-password", "wrong-password-xx");
  const tClick = Date.now();
  await chrome.click('button[type="submit"]');

  let tFirstChange = null, messageText = null, buttonDisabled = null, buttonText = null;
  for (let i = 0; i < 150; i++) {
    const state = await chrome.js(`
      (() => {
        const msg = document.querySelector('[role="alert"], [role="status"]');
        const btn = document.querySelector('button[type="submit"]');
        return { msg: msg ? msg.textContent : null, btnDisabled: btn ? btn.disabled : null, btnText: btn ? btn.textContent : null };
      })()
    `);
    if (state.msg) { messageText = state.msg; buttonDisabled = state.btnDisabled; buttonText = state.btnText; tFirstChange = Date.now(); break; }
    await new Promise((r) => setTimeout(r, 15));
  }
  results.rateLimited = { pressToMessage_ms: tFirstChange - tClick, messageText, buttonDisabled, buttonText };
  await chrome.shot(`${OUT}/shots/b5-rate-limited-ui.png`);

  const samples = [];
  for (let i = 0; i < 8; i++) {
    const state = await chrome.js(`
      (() => {
        const btn = document.querySelector('button[type="submit"]');
        return { btnText: btn.textContent, btnDisabled: btn.disabled };
      })()
    `);
    samples.push({ tMs: Date.now() - tClick, ...state });
    await new Promise((r) => setTimeout(r, 1300));
  }
  results.cooldownSamples = samples;

  // try clicking while disabled (should be a no-op / not fire request)
  chrome.reset_requests();
  await chrome.click('button[type="submit"]').catch(() => {});
  await new Promise((r) => setTimeout(r, 200));
  results.clickWhileDisabled = { loginRequestsFired: chrome.requests().filter(r => r.url.includes('/api/login')).length };

  writeFileSync(`${OUT}/b2-ratelimit-ui.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await chrome.close();
}
