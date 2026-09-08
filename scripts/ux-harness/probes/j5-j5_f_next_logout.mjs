import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};

// --- Test 1: anonymous visit to /admin -> redirected to /login?next=%2Fadmin ---
{
  const chrome = await Chrome.launch({ name: "j5-next-anon", width: 1280, height: 900 });
  try {
    await chrome.goto(`${BASE}/admin`, "#auth-email");
    const url = await chrome.js(`location.pathname + location.search`);
    results.anonAdminRedirect = { landedOn: url };
  } finally { await chrome.close(); }
}

// --- Test 2: login as owner with that next= should land on /admin ---
{
  const chrome = await Chrome.launch({ name: "j5-next-owner", width: 1280, height: 900 });
  try {
    await chrome.goto(`${BASE}/login?next=%2Fadmin`, "#auth-email");
    await chrome.type('#auth-email', 'owner@example.test');
    await chrome.type('#auth-password', 'probe-pass-12345');
    const t0 = Date.now();
    await chrome.click('button[type="submit"]');
    let landed = null, tLanded = null;
    for (let i = 0; i < 150; i++) {
      const path = await chrome.js(`location.pathname`);
      if (path !== '/login') { landed = path; tLanded = Date.now(); break; }
      await new Promise((r) => setTimeout(r, 15));
    }
    results.ownerNextRespected = { pressToLand_ms: tLanded ? tLanded - t0 : null, landedPath: landed };
    await chrome.shot(`${OUT}/shots/f1-owner-next-admin.png`);
  } finally { await chrome.close(); }
}

// --- Test 3: member (non-admin) login with next=/admin -> server should not let them stay on /admin ---
{
  const chrome = await Chrome.launch({ name: "j5-next-member", width: 1280, height: 900 });
  try {
    await chrome.goto(`${BASE}/login?next=%2Fadmin`, "#auth-email");
    await chrome.type('#auth-email', 'member-active-1@example.test');
    await chrome.type('#auth-password', 'probe-pass-12345');
    await chrome.click('button[type="submit"]');
    // Poll a couple of times to see if there's a bounce (client navigates to /admin, then server redirects to /)
    const hops = [];
    for (let i = 0; i < 30; i++) {
      const path = await chrome.js(`location.pathname`);
      hops.push({ t: Date.now(), path });
      await new Promise((r) => setTimeout(r, 60));
    }
    results.memberNextToAdmin = { hops };
    await chrome.shot(`${OUT}/shots/f2-member-next-admin.png`);
  } finally { await chrome.close(); }
}

// --- Test 4: open-redirect sanitization: next=//evil.com ---
{
  const chrome = await Chrome.launch({ name: "j5-next-evil", width: 1280, height: 900 });
  try {
    await chrome.goto(`${BASE}/login?next=${encodeURIComponent('//evil.com')}`, "#auth-email");
    await chrome.type('#auth-email', 'member-active-1@example.test');
    await chrome.type('#auth-password', 'probe-pass-12345');
    await chrome.click('button[type="submit"]');
    await new Promise(r => setTimeout(r, 400));
    const finalUrl = await chrome.js(`location.href`);
    results.openRedirectGuard = { finalUrl };
  } finally { await chrome.close(); }
}

// --- Test 5: logout from workbench topbar (member) ---
{
  const chrome = await Chrome.launch({ name: "j5-logout-member", width: 1280, height: 900 });
  try {
    await chrome.login('member-active-1@example.test', 'probe-pass-12345', { baseUrl: BASE });
    await new Promise(r => setTimeout(r, 200));
    // open avatar menu, screenshot to see how far down "退出登录" is
    const avatarBtn = await chrome.js(`
      (() => { const el = document.querySelector('[aria-label="账号与设置"]'); if(!el) return null; const r = el.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()
    `);
    if (avatarBtn) await chrome.clickAt(avatarBtn.x, avatarBtn.y);
    await new Promise(r => setTimeout(r, 250));
    await chrome.shot(`${OUT}/shots/f3-member-menu-open.png`);
    const menuInfo = await chrome.js(`
      (() => {
        const items = [...document.querySelectorAll('[role="menuitem"]')];
        return items.map((el, i) => ({ i, text: el.textContent.trim() }));
      })()
    `);
    results.memberMenuItems = menuInfo;
    const logoutItem = await chrome.js(`
      (() => {
        const items = [...document.querySelectorAll('[role="menuitem"]')];
        const el = items.find(e => e.textContent.includes('退出登录'));
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width/2, y: r.top + r.height/2 };
      })()
    `);
    if (logoutItem) {
      const t0 = Date.now();
      await chrome.clickAt(logoutItem.x, logoutItem.y);
      let landed = null, tLanded = null;
      for (let i = 0; i < 100; i++) {
        const path = await chrome.js(`location.pathname`);
        if (path === '/login') { landed = path; tLanded = Date.now(); break; }
        await new Promise((r) => setTimeout(r, 15));
      }
      results.memberLogout = { clicksToLogout: 2, pressToLand_ms: tLanded ? tLanded - t0 : null, landedPath: landed };
    } else {
      results.memberLogout = { error: 'logout item not found' };
    }
    await chrome.shot(`${OUT}/shots/f4-member-after-logout.png`);
  } finally { await chrome.close(); }
}

// --- Test 6: logout from admin dropdown (owner) ---
{
  const chrome = await Chrome.launch({ name: "j5-logout-owner", width: 1280, height: 900 });
  try {
    await chrome.login('owner@example.test', 'probe-pass-12345', { baseUrl: BASE });
    await chrome.goto(`${BASE}/admin`, '[aria-label="账号与设置"]');
    const avatarBtn = await chrome.js(`
      (() => { const el = document.querySelector('[aria-label="账号与设置"]'); const r = el.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()
    `);
    await chrome.clickAt(avatarBtn.x, avatarBtn.y);
    await new Promise(r => setTimeout(r, 200));
    await chrome.shot(`${OUT}/shots/f5-admin-menu-open.png`);
    const logoutItem = await chrome.js(`
      (() => {
        const items = [...document.querySelectorAll('[role="menuitem"]')];
        const el = items.find(e => e.textContent.includes('退出登录'));
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width/2, y: r.top + r.height/2 };
      })()
    `);
    const t0 = Date.now();
    await chrome.clickAt(logoutItem.x, logoutItem.y);
    let landed = null, tLanded = null;
    for (let i = 0; i < 100; i++) {
      const path = await chrome.js(`location.pathname`);
      if (path === '/login') { landed = path; tLanded = Date.now(); break; }
      await new Promise((r) => setTimeout(r, 15));
    }
    results.ownerAdminLogout = { clicksToLogout: 2, pressToLand_ms: tLanded ? tLanded - t0 : null, landedPath: landed };
  } finally { await chrome.close(); }
}

writeFileSync(`${OUT}/f-next-logout.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
