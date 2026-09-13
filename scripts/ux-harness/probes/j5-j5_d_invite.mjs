import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const INVITE_CODE = "QhhSNeF6h-zRuRP-"; // probe-invite-1
const results = {};

const chrome = await Chrome.launch({ name: "j5-invite", width: 1280, height: 900 });
try {
  const t0 = Date.now();
  await chrome.goto(`${BASE}/login?invite=${encodeURIComponent(INVITE_CODE)}`, "#auth-email");
  const tLoaded = Date.now();
  const landingState = await chrome.js(`
    (() => {
      const registerTab = document.getElementById('auth-tab-register');
      const inviteField = document.getElementById('auth-invite');
      return {
        registerTabSelected: registerTab ? registerTab.getAttribute('aria-selected') : null,
        inviteFieldValue: inviteField ? inviteField.value : null,
        title: document.getElementById('auth-title')?.textContent,
      };
    })()
  `);
  results.landing = { navToReady_ms: tLoaded - t0, ...landingState };
  await chrome.shot(`${OUT}/shots/d1-invite-landing.png`);

  // wait for preview resolution (debounce ~400ms + network)
  let tPreview = null, previewText = null;
  const tWaitStart = Date.now();
  for (let i = 0; i < 60; i++) {
    const txt = await chrome.js(`
      (() => { const el = [...document.querySelectorAll('span')].find(s => s.textContent.includes('邀请码有效') || s.textContent.includes('邀请码无效')); return el ? el.textContent : null; })()
    `);
    if (txt) { previewText = txt; tPreview = Date.now(); break; }
    await new Promise((r) => setTimeout(r, 15));
  }
  results.validInvitePreview = { debounceToPreview_ms: tPreview ? tPreview - tWaitStart : null, previewText };
  await chrome.shot(`${OUT}/shots/d2-invite-preview-valid.png`);

  // Complete registration with the invite -> should auto-login and redirect to "/"
  const email = `probe-invite1-${Date.now()}@example.test`;
  await chrome.type('#auth-email', email);
  await chrome.type('#auth-password', 'probe-pass-12345');
  const tSubmit = Date.now();
  await chrome.click('button[type="submit"]');
  let tRedirect = null, finalPath = null;
  for (let i = 0; i < 150; i++) {
    const path = await chrome.js(`location.pathname`);
    if (path !== '/login') { tRedirect = Date.now(); finalPath = path; break; }
    await new Promise((r) => setTimeout(r, 15));
  }
  results.autoRegisterLogin = {
    pressToRedirect_ms: tRedirect ? tRedirect - tSubmit : null,
    finalPath,
    email,
  };
  await new Promise(r => setTimeout(r, 300));
  await chrome.shot(`${OUT}/shots/d3-after-invite-register.png`);
  results.consoleErrors = chrome.console_errors();

  writeFileSync(`${OUT}/d-invite.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await chrome.close();
}
