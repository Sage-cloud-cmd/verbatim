import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const PASS = "probe-pass-12345";
const results = { attempts: [] };

const chrome = await Chrome.launch({ name: "j5-errors", width: 1280, height: 900 });

async function submitAndMeasure(email, password, label) {
  await chrome.goto(`${BASE}/login`, "#auth-email");
  await chrome.type("#auth-email", email);
  await chrome.type("#auth-password", password);
  const tClick = Date.now();
  await chrome.click('button[type="submit"]');
  // poll for message or button state change
  let tFirstChange = null;
  let tFinal = null;
  let messageText = null;
  let buttonDisabled = null;
  let buttonText = null;
  for (let i = 0; i < 150; i++) {
    const state = await chrome.js(`
      (() => {
        const msg = document.querySelector('[role="alert"], [role="status"]');
        const btn = document.querySelector('button[type="submit"]');
        return {
          msg: msg ? msg.textContent : null,
          btnDisabled: btn ? btn.disabled : null,
          btnText: btn ? btn.textContent : null,
        };
      })()
    `);
    if (tFirstChange === null && (state.msg || state.btnDisabled)) tFirstChange = Date.now();
    if (state.msg) { messageText = state.msg; buttonDisabled = state.btnDisabled; buttonText = state.btnText; tFinal = Date.now(); break; }
    await new Promise((r) => setTimeout(r, 15));
  }
  const rec = {
    label, email,
    pressToFirstChange_ms: tFirstChange ? tFirstChange - tClick : null,
    pressToFinal_ms: tFinal ? tFinal - tClick : null,
    messageText, buttonDisabled, buttonText,
  };
  results.attempts.push(rec);
  return rec;
}

try {
  // 1: wrong password for an approved active user
  console.log(await submitAndMeasure("member-active-1@example.test", "wrong-password-xx", "wrong-password"));
  await chrome.shot(`${OUT}/shots/b1-wrong-password.png`);

  // 2: pending account, correct password
  console.log(await submitAndMeasure("member-pending-1@example.test", PASS, "pending-account"));
  await chrome.shot(`${OUT}/shots/b2-pending-account.png`);

  // 3: disabled account, correct password
  console.log(await submitAndMeasure("member-disabled@example.test", PASS, "disabled-account"));
  await chrome.shot(`${OUT}/shots/b3-disabled-account.png`);

  // 4: rejected account, correct password
  console.log(await submitAndMeasure("member-rejected@example.test", PASS, "rejected-account"));
  await chrome.shot(`${OUT}/shots/b4-rejected-account.png`);

  // IME test: type email/password normally, then simulate an IME composition
  // session on the password field and press Enter while composing -> must NOT submit.
  await chrome.goto(`${BASE}/login`, "#auth-email");
  await chrome.type("#auth-email", "member-active-1@example.test");
  await chrome.js(`
    (() => {
      const el = document.getElementById('auth-password');
      el.focus();
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    })()
  `);
  chrome.reset_requests();
  // Enter while composing (isComposing true is hard to force via CDP synthetic key,
  // but our compositionstart flag in useEnterSubmit covers it regardless of native isComposing).
  await chrome.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await chrome.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await new Promise((r) => setTimeout(r, 300));
  const afterComposingEnter = await chrome.js(`location.pathname`);
  const loginReqsDuringCompose = chrome.requests().filter(r => r.url.includes('/api/login'));
  results.imeGuard = {
    stayedOnLoginPath: afterComposingEnter === "/login",
    loginRequestsFired: loginReqsDuringCompose.length,
  };
  // now end composition and press Enter for real -> should submit (counts as attempt 5)
  await chrome.js(`
    (() => {
      const el = document.getElementById('auth-password');
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    })()
  `);
  await chrome.type("#auth-password", "wrong-password-xx");
  chrome.reset_requests();
  const tEnter = Date.now();
  await chrome.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await chrome.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await new Promise((r) => setTimeout(r, 500));
  const loginReqsAfterRealEnter = chrome.requests().filter(r => r.url.includes('/api/login'));
  results.enterSubmitAfterComposition = {
    msSincePress: Date.now() - tEnter,
    loginRequestsFired: loginReqsAfterRealEnter.length,
  };

  // Continue burning attempts 6,7,8 with plain wrong password (no page reload needed, still on /login after failed attempt)
  for (let i = 6; i <= 8; i++) {
    console.log(await submitAndMeasure("member-active-1@example.test", "wrong-password-xx", `burn-${i}`));
  }

  // 9th attempt -> should trigger 429 + cooldown
  const rec9 = await submitAndMeasure("member-active-1@example.test", "wrong-password-xx", "rate-limited-9th");
  console.log(rec9);
  await chrome.shot(`${OUT}/shots/b5-rate-limited.png`);

  // capture cooldown countdown over next few seconds
  const cooldownSamples = [];
  for (let i = 0; i < 6; i++) {
    const btnText = await chrome.js(`document.querySelector('button[type="submit"]').textContent`);
    const btnDisabled = await chrome.js(`document.querySelector('button[type="submit"]').disabled`);
    cooldownSamples.push({ t: Date.now(), btnText, btnDisabled });
    await new Promise((r) => setTimeout(r, 1500));
  }
  results.cooldownSamples = cooldownSamples;

  writeFileSync(`${OUT}/b-errors.json`, JSON.stringify(results, null, 2));
} finally {
  await chrome.close();
}
console.log("DONE");
