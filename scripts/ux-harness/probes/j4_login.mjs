// J4-1 登录页手机端。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, TARGETS_JS, GLOBAL_JS, fmtTargets } from "./j4_lib.mjs";

const log = (...a) => console.log(...a);

const chrome = await Chrome.launch({ name: "j4-login", width: 375, height: 812 });
try {
  await chrome.viewport(375, 812, true, true);
  await chrome.goto(`${BASE}/login`, "#auth-email");
  await new Promise((r) => setTimeout(r, 300));

  log("=== 全局扫描 375x812 ===");
  log(JSON.stringify(await chrome.js(GLOBAL_JS), null, 1));

  const targets = await chrome.js(TARGETS_JS);
  log("=== 命中框（全部）===");
  log(fmtTargets(targets));

  await chrome.shot(`${SHOTS}/01-login-375.png`);

  // 眼睛按钮
  const eye = await chrome.js(`
    (() => {
      const b = document.querySelector('button[aria-label*="密码"]');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      const cs = getComputedStyle(b);
      return { w: r.width, h: r.height, x: r.left, y: r.top, pad: cs.padding, label: b.getAttribute('aria-label') };
    })()`);
  log("=== 眼睛按钮 ===", JSON.stringify(eye));

  // 点一下眼睛（触摸）
  if (eye) {
    await chrome.tap(Math.round(eye.x + eye.w / 2), Math.round(eye.y + eye.h / 2));
    await new Promise((r) => setTimeout(r, 150));
    const type = await chrome.js(`document.querySelector('#auth-password').type`);
    log("眼睛点击后 password type =", type);
    await chrome.tap(Math.round(eye.x + eye.w / 2), Math.round(eye.y + eye.h / 2));
  }

  // 主按钮位置（未聚焦时）
  const sub = await chrome.js(`
    (() => { const b = document.querySelector('#auth-form button[type="submit"]') || [...document.querySelectorAll('button')].find(x=>x.type==='submit');
      if(!b) return null; const r=b.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), w: Math.round(r.width), inView: r.bottom <= innerHeight, innerHeight }; })()`);
  log("=== 提交按钮（812 高）===", JSON.stringify(sub));

  // 模拟软键盘：视口高 512
  await chrome.js(`document.querySelector('#auth-email').focus()`);
  await chrome.viewport(375, 512, true, true);
  await new Promise((r) => setTimeout(r, 300));
  const subKb = await chrome.js(`
    (() => { const b=[...document.querySelectorAll('button')].find(x=>x.type==='submit'); const r=b.getBoundingClientRect();
      const f=document.activeElement; const fr=f.getBoundingClientRect();
      return { submitTop: Math.round(r.top), submitBottom: Math.round(r.bottom), innerHeight, submitInView: r.bottom<=innerHeight,
               focusId: f.id, focusTop: Math.round(fr.top), focusBottom: Math.round(fr.bottom), focusInView: fr.bottom<=innerHeight,
               scrollY: Math.round(scrollY), scrollH: document.documentElement.scrollHeight }; })()`);
  log("=== 软键盘模拟 375x512（email 聚焦）===", JSON.stringify(subKb));
  await chrome.shot(`${SHOTS}/02-login-375-keyboard.png`);

  // 密码框聚焦时
  await chrome.js(`document.querySelector('#auth-password').focus()`);
  await new Promise((r) => setTimeout(r, 200));
  const pwKb = await chrome.js(`
    (() => { const b=[...document.querySelectorAll('button')].find(x=>x.type==='submit'); const r=b.getBoundingClientRect();
      const f=document.activeElement; const fr=f.getBoundingClientRect();
      return { submitBottom: Math.round(r.bottom), innerHeight, submitInView: r.bottom<=innerHeight, focusId: f.id, focusBottom: Math.round(fr.bottom) }; })()`);
  log("=== 软键盘模拟 密码聚焦 ===", JSON.stringify(pwKb));
  await chrome.shot(`${SHOTS}/03-login-375-keyboard-password.png`);

  // Enter 提交 + 错误文案位置
  await chrome.viewport(375, 812, true, true);
  await chrome.type("#auth-email", "member-active-2@example.test");
  await chrome.type("#auth-password", "wrong-password-000");
  const t0 = Date.now();
  await chrome.js(`document.querySelector('#auth-password').focus()`);
  await chrome.key("Enter");
  // 等错误出现
  let msgInfo = null;
  for (let i = 0; i < 60; i++) {
    msgInfo = await chrome.js(`
      (() => {
        const el = [...document.querySelectorAll('*')].find(e => /密码|错误|失败|不正确|无效/.test(e.textContent||'') && e.children.length===0 && e.textContent.trim().length<60 && !e.closest('label'));
        const m = document.querySelector('[class*="message"],[role="alert"],[class*="error"]');
        const target = m || el;
        if (!target) return null;
        const r = target.getBoundingClientRect();
        return { text: target.textContent.trim().slice(0,60), top: Math.round(r.top), bottom: Math.round(r.bottom), cls: (typeof target.className==='string'?target.className:'') };
      })()`);
    if (msgInfo && /密码|错误|失败|不正确|无效|凭据/.test(msgInfo.text)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  log(`=== Enter 提交 → 错误出现 ${Date.now() - t0}ms ===`, JSON.stringify(msgInfo));
  await chrome.shot(`${SHOTS}/04-login-375-error.png`);

  // 错误态 + 软键盘：错误行还看得见吗
  await chrome.viewport(375, 512, true, true);
  await chrome.js(`document.querySelector('#auth-password').focus()`);
  await new Promise((r) => setTimeout(r, 250));
  const errKb = await chrome.js(`
    (() => { const m = document.querySelector('[role="alert"],[class*="message"],[class*="error"]');
      if(!m) return null; const r=m.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), innerHeight, inView: r.top>=0 && r.bottom<=innerHeight, text: m.textContent.trim().slice(0,40) }; })()`);
  log("=== 错误文案 + 软键盘 ===", JSON.stringify(errKb));
  await chrome.shot(`${SHOTS}/05-login-375-error-keyboard.png`);

  // 注册 tab
  await chrome.viewport(375, 812, true, true);
  await chrome.tapText("注册");
  await new Promise((r) => setTimeout(r, 300));
  await chrome.shot(`${SHOTS}/06-login-375-register.png`);
  const regTargets = await chrome.js(TARGETS_JS);
  log("=== 注册模式命中框 ===");
  log(fmtTargets(regTargets));
  log("=== 注册模式全局 ===", JSON.stringify(await chrome.js(GLOBAL_JS)).slice(0, 800));

  log("=== console errors ===", JSON.stringify(chrome.console_errors()));
} finally {
  await chrome.close();
}
