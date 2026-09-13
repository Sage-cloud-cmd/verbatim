import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};

const chrome = await Chrome.launch({ name: "j5-register2", width: 1280, height: 900 });
try {
  await chrome.goto(`${BASE}/login`, "#auth-email");
  await chrome.click('#auth-tab-register');
  await new Promise((r) => setTimeout(r, 100));
  await chrome.type('#auth-email', `probe-noinvite-${Date.now()}@example.test`);
  await chrome.type('#auth-password', 'probe-pass-12345');
  // leave invite blank entirely (don't type anything)
  const inviteVal = await chrome.js(`document.getElementById('auth-invite').value`);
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
  const emailAfter = await chrome.js(`document.getElementById('auth-email').value`);
  results.registerNoInvite = {
    inviteValueBeforeSubmit: inviteVal,
    pressToMessage_ms: tMsg ? tMsg - tSubmit : null,
    messageText: msgText,
    formResetAfterSuccess: emailAfter === "",
  };
  await chrome.shot(`${OUT}/shots/c3b-register-no-invite-submitted.png`);

  writeFileSync(`${OUT}/c2-register-noinvite.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await chrome.close();
}
