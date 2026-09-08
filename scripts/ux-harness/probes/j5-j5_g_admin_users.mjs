import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};

const chrome = await Chrome.launch({ name: "j5-admin-users", width: 1280, height: 900 });

async function save() { writeFileSync(`${OUT}/g-admin-users.json`, JSON.stringify(results, null, 2)); }

try {
  // --- cold load /admin timing per section ---
  const t0 = Date.now();
  await chrome.goto(`${BASE}/admin`, false);
  await chrome.js(`document.cookie`); // noop to ensure connectivity
  // need to log in first actually; let's do proper login via helper then reload /admin cold
} catch (e) { results.err0 = String(e); }

try {
  await chrome.login('owner@example.test', 'probe-pass-12345', { baseUrl: BASE });
  chrome.reset_requests();
  const t0 = Date.now();
  await chrome.goto(`${BASE}/admin`, '.stack, [role="tablist"]');
  const tReady = Date.now();
  await new Promise(r => setTimeout(r, 400));
  const requests = chrome.requests();
  results.coldLoadAdmin = {
    navToPanelReady_ms: tReady - t0,
    requestCount: requests.length,
    requests: requests.map(r => ({ method: r.method, url: r.url.replace(BASE, ''), status: r.status })),
  };
  await chrome.shot(`${OUT}/shots/g1-admin-overview.png`);
} catch (e) { results.errColdLoad = String(e); }
await save();

// --- section switching timing (click through all 5 tabs) ---
try {
  const tabs = ['users', 'access', 'shared-ai', 'audit', 'overview'];
  const switchTimings = [];
  for (const tab of tabs) {
    chrome.reset_requests();
    const t0 = Date.now();
    await chrome.click(`#admin-tab-${tab}`);
    // wait for panel content: either skeleton disappears or content appears
    let tContentVisible = null;
    for (let i = 0; i < 100; i++) {
      const hasSkeleton = await chrome.js(`!!document.querySelector('[aria-busy="true"]')`);
      if (!hasSkeleton) { tContentVisible = Date.now(); break; }
      await new Promise(r => setTimeout(r, 10));
    }
    await new Promise(r => setTimeout(r, 150));
    const reqs = chrome.requests();
    switchTimings.push({
      tab,
      pressToTabActive_ms: Date.now() - t0 > 0 ? null : null,
      pressToContentSettled_ms: tContentVisible ? tContentVisible - t0 : null,
      requestCount: reqs.length,
      requestUrls: reqs.map(r => r.url.replace(BASE, '')),
    });
  }
  results.sectionSwitching = switchTimings;
} catch (e) { results.errSectionSwitch = String(e); }
await save();

// --- keyboard: arrow-key navigation across section pills ---
try {
  await chrome.click('#admin-tab-overview');
  await new Promise(r => setTimeout(r, 100));
  await chrome.js(`document.getElementById('admin-tab-overview').focus()`);
  const before = await chrome.js(`document.activeElement.id`);
  await chrome.key('ArrowRight');
  await new Promise(r => setTimeout(r, 100));
  const after1 = await chrome.js(`({ active: document.activeElement.id, hash: location.hash })`);
  await chrome.key('ArrowRight');
  await new Promise(r => setTimeout(r, 100));
  const after2 = await chrome.js(`({ active: document.activeElement.id, hash: location.hash })`);
  await chrome.key('ArrowLeft');
  await new Promise(r => setTimeout(r, 100));
  const after3 = await chrome.js(`({ active: document.activeElement.id, hash: location.hash })`);
  await chrome.key('End');
  await new Promise(r => setTimeout(r, 100));
  const afterEnd = await chrome.js(`({ active: document.activeElement.id, hash: location.hash })`);
  await chrome.key('Home');
  await new Promise(r => setTimeout(r, 100));
  const afterHome = await chrome.js(`({ active: document.activeElement.id, hash: location.hash })`);
  results.keyboardSectionNav = { before, after1, after2, after3, afterEnd, afterHome };
} catch (e) { results.errKeyboardNav = String(e); }
await save();

// --- browser back/forward with hash routing ---
try {
  await chrome.click('#admin-tab-users');
  await new Promise(r => setTimeout(r, 150));
  await chrome.click('#admin-tab-audit');
  await new Promise(r => setTimeout(r, 150));
  const beforeBack = await chrome.js(`location.hash`);
  await chrome.js(`history.back()`);
  await new Promise(r => setTimeout(r, 150));
  const afterBack = await chrome.js(`location.hash`);
  results.backForward = { beforeBack, afterBack };
} catch (e) { results.errBackForward = String(e); }
await save();

// --- Approve a pending user: click count + timing + optimistic-or-not + toast content ---
try {
  await chrome.click('#admin-tab-users');
  await new Promise(r => setTimeout(r, 200));
  await chrome.shot(`${OUT}/shots/g2-users-section.png`);

  const pendingRow = await chrome.js(`
    (() => {
      const rows = [...document.querySelectorAll('li')];
      const row = rows.find(li => li.textContent.includes('待审核') && li.querySelector('button'));
      if (!row) return null;
      const emailEl = row.querySelector('span');
      const btn = [...row.querySelectorAll('button')].find(b => b.textContent.trim() === '批准');
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { email: emailEl ? emailEl.textContent : null, x: r.left + r.width/2, y: r.top + r.height/2 };
    })()
  `);
  results.pendingRowFound = pendingRow;

  if (pendingRow) {
    chrome.reset_requests();
    const t0 = Date.now();
    await chrome.clickAt(pendingRow.x, pendingRow.y);
    // sample DOM state repeatedly to find first visual change (loading spinner) and final change (badge text)
    let tFirstChange = null, tFinal = null, badgeSamples = [];
    for (let i = 0; i < 200; i++) {
      const state = await chrome.js(`
        (() => {
          const btns = [...document.querySelectorAll('button')];
          const approveBtn = btns.find(b => b.textContent.includes('处理中') || b.textContent.trim() === '批准');
          return {
            btnText: approveBtn ? approveBtn.textContent.trim() : null,
            btnBusy: approveBtn ? approveBtn.getAttribute('aria-busy') : null,
          };
        })()
      `);
      badgeSamples.push({ t: Date.now() - t0, ...state });
      if (tFirstChange === null && state.btnBusy === 'true') tFirstChange = Date.now();
      if (tFirstChange !== null && state.btnBusy !== 'true' && state.btnText !== '批准') { tFinal = Date.now(); break; }
      if (i > 5 && state.btnText === null) { tFinal = Date.now(); break; } // approve button gone = row updated
      await new Promise(r => setTimeout(r, 10));
    }
    await new Promise(r => setTimeout(r, 300));
    const reqs = chrome.requests();
    results.approveFlow = {
      clicksToApprove: 2, // land on /admin -> click 账号管理 tab -> click 批准 (counting tab click + approve click; landing itself doesn't count)
      pressToLoadingState_ms: tFirstChange ? tFirstChange - t0 : null,
      pressToRowUpdated_ms: tFinal ? tFinal - t0 : null,
      requestsFired: reqs.map(r => ({ method: r.method, url: r.url.replace(BASE, ''), status: r.status })),
    };
    await chrome.shot(`${OUT}/shots/g3-after-approve.png`);
    // toast content
    const toastInfo = await chrome.js(`
      (() => {
        const toasts = [...document.querySelectorAll('[role="status"], [role="alert"]')].filter(el => el.closest('[class*="toast"]') || el.className.toLowerCase().includes('toast'));
        return toasts.map(t => ({ text: t.textContent, hasButtons: t.querySelectorAll('button').length }));
      })()
    `);
    results.toastAfterApprove = toastInfo;
  }
} catch (e) { results.errApprove = String(e); }
await save();

// --- ConfirmAction: reset password flow with Esc test first, then real confirm ---
try {
  const rows = await chrome.js(`
    (() => {
      const items = [...document.querySelectorAll('li')];
      return items.map((li, i) => ({ i, text: li.querySelector('.email, span')?.textContent || li.textContent.slice(0,40) }));
    })()
  `);
  results.userRowsDebug = rows.slice(0, 10);

  // find an approved non-admin, non-self user's "more actions" button
  const moreBtn = await chrome.js(`
    (() => {
      const rows = [...document.querySelectorAll('li')];
      const row = rows.find(li => li.textContent.includes('已启用') && !li.textContent.includes('管理员') && li.querySelector('[aria-label*="更多操作"]'));
      if (!row) return null;
      const btn = row.querySelector('[aria-label*="更多操作"]');
      const r = btn.getBoundingClientRect();
      return { label: btn.getAttribute('aria-label'), x: r.left + r.width/2, y: r.top + r.height/2 };
    })()
  `);
  results.moreBtnFound = moreBtn;

  if (moreBtn) {
    await chrome.clickAt(moreBtn.x, moreBtn.y);
    await new Promise(r => setTimeout(r, 200));
    await chrome.shot(`${OUT}/shots/g4-dropdown-open.png`);
    const resetItem = await chrome.js(`
      (() => {
        const items = [...document.querySelectorAll('[role="menuitem"]')];
        const el = items.find(e => e.textContent.includes('重置密码'));
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width/2, y: r.top + r.height/2 };
      })()
    `);
    results.resetItemFound = resetItem;
    if (resetItem) {
      await chrome.clickAt(resetItem.x, resetItem.y);
      await new Promise(r => setTimeout(r, 300)); // wait past armDwellMs 400? actually need >400ms before confirm click is accepted; but Esc test doesn't need that
      await chrome.shot(`${OUT}/shots/g5-reset-armed.png`);
      const armedText = await chrome.js(`
        (() => { const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('确认重置')); return btn ? btn.textContent : null; })()
      `);
      results.resetArmedButtonText = armedText;

      // Esc should disarm
      await chrome.key('Escape');
      await new Promise(r => setTimeout(r, 150));
      const afterEsc = await chrome.js(`
        (() => { const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('重置密码')); return btn ? btn.textContent : 'GONE (still confirm state)'; })()
      `);
      results.resetAfterEsc = afterEsc;

      // Re-open and actually confirm this time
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
      if (resetItem2) {
        await chrome.clickAt(resetItem2.x, resetItem2.y);
        await new Promise(r => setTimeout(r, 500)); // past armDwellMs
        const t0 = Date.now();
        const confirmBtn = await chrome.js(`
          (() => { const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('确认重置')); if(!btn) return null; const r = btn.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()
        `);
        if (confirmBtn) {
          await chrome.clickAt(confirmBtn.x, confirmBtn.y);
          let tempPassword = null, tShown = null;
          for (let i = 0; i < 150; i++) {
            const code = await chrome.js(`
              (() => { const c = document.querySelector('code'); return c ? c.textContent : null; })()
            `);
            if (code) { tempPassword = code; tShown = Date.now(); break; }
            await new Promise(r => setTimeout(r, 15));
          }
          results.resetPasswordResult = { pressToShown_ms: tShown ? tShown - t0 : null, hasTempPassword: !!tempPassword };
          await chrome.shot(`${OUT}/shots/g6-temp-password-shown.png`);

          // click copy button
          const copyBtn = await chrome.js(`
            (() => { const btns = [...document.querySelectorAll('button')]; const b = btns.find(x => x.textContent.trim()==='复制'); if(!b) return null; const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()
          `);
          if (copyBtn) {
            await chrome.clickAt(copyBtn.x, copyBtn.y);
            await new Promise(r => setTimeout(r, 200));
            const clip = await chrome.js(`navigator.clipboard.readText().catch(() => 'READ_DENIED')`);
            results.copyPasswordClipboard = clip;
          }

          // now refresh account list -> temp password should disappear (single-view semantics)
          const refreshBtn = await chrome.js(`
            (() => { const btns=[...document.querySelectorAll('button')]; const b = btns.find(x=>x.textContent.trim()==='刷新'); if(!b) return null; const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()
          `);
          if (refreshBtn) {
            await chrome.clickAt(refreshBtn.x, refreshBtn.y);
            await new Promise(r => setTimeout(r, 400));
            const stillShown = await chrome.js(`!!document.querySelector('code')`);
            results.tempPasswordGoneAfterRefresh = !stillShown;
            await chrome.shot(`${OUT}/shots/g7-after-refresh-temp-gone.png`);
          }
        }
      }
    }
  }
} catch (e) { results.errResetPassword = String(e); }
await save();

results.consoleErrors = chrome.console_errors();
await save();
await chrome.close();
console.log(JSON.stringify(results, null, 2));
