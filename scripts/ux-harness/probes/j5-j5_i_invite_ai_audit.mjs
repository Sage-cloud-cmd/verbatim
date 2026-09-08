import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};
const chrome = await Chrome.launch({ name: "j5-invite-ai", width: 1280, height: 900 });
async function save() { writeFileSync(`${OUT}/i-invite-ai-audit.json`, JSON.stringify(results, null, 2)); }

try {
  await chrome.login('owner@example.test', 'probe-pass-12345', { baseUrl: BASE });
  await chrome.goto(`${BASE}/admin#access`, '[role="tablist"]');
  await new Promise(r => setTimeout(r, 300));
  await chrome.shot(`${OUT}/shots/i1-access-section.png`);

  // fill invite form: label, uses, ttl
  const labelInput = await chrome.js(`
    (() => { const el = [...document.querySelectorAll('input')].find(i => i.previousElementSibling?.textContent?.includes('备注') || i.closest('div')?.querySelector('label')?.textContent?.includes('备注')); return !!el; })()
  `);
  // Use label text to find inputs via their associated <label>
  const inputsMap = await chrome.js(`
    (() => {
      const labels = [...document.querySelectorAll('label')];
      const map = {};
      for (const l of labels) {
        const forId = l.getAttribute('for');
        if (forId) map[l.textContent.trim()] = forId;
      }
      return map;
    })()
  `);
  results.inputsMap = inputsMap;

  const labelId = Object.entries(inputsMap).find(([k]) => k.includes('备注'))?.[1];
  const usesId = Object.entries(inputsMap).find(([k]) => k.includes('可用次数'))?.[1];
  const ttlId = Object.entries(inputsMap).find(([k]) => k.includes('有效期'))?.[1];
  if (labelId) await chrome.type(`#${labelId}`, 'J5审计测试');
  if (usesId) { await chrome.js(`document.getElementById('${usesId}').select()`); await chrome.type(`#${usesId}`, '3'); }
  if (ttlId) { await chrome.js(`document.getElementById('${ttlId}').select()`); await chrome.type(`#${ttlId}`, '7'); }

  chrome.reset_requests();
  const t0 = Date.now();
  const genBtn = await chrome.js(`
    (() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim()==='生成邀请码'); if(!b) return null; const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()
  `);
  await chrome.clickAt(genBtn.x, genBtn.y);
  let tShown = null, code = null;
  for (let i = 0; i < 150; i++) {
    const c = await chrome.js(`(() => { const el = document.querySelector('code'); return el ? el.textContent : null; })()`);
    if (c) { code = c; tShown = Date.now(); break; }
    await new Promise(r => setTimeout(r, 15));
  }
  results.inviteCreated = { pressToShown_ms: tShown ? tShown - t0 : null, code, requests: chrome.requests().map(r=>({method:r.method,url:r.url.replace(BASE,''),status:r.status})) };
  await chrome.shot(`${OUT}/shots/i2-invite-created.png`);

  // copy link
  const copyBtn = await chrome.js(`
    (() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim()==='复制链接'); if(!b) return null; const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()
  `);
  if (copyBtn) {
    await chrome.clickAt(copyBtn.x, copyBtn.y);
    await new Promise(r => setTimeout(r, 150));
    const clip = await chrome.js(`navigator.clipboard.readText().catch(() => 'READ_DENIED')`);
    results.copiedLink = clip;
  }

  // close the "issued" callout, then revoke this invite from the list below
  const closeBtn = await chrome.js(`
    (() => { const btns = [...document.querySelectorAll('button')].filter(x => x.textContent.trim()==='关闭'); const b = btns[0]; if(!b) return null; const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()
  `);
  if (closeBtn) { await chrome.clickAt(closeBtn.x, closeBtn.y); await new Promise(r => setTimeout(r, 150)); }
  await chrome.shot(`${OUT}/shots/i3-after-close-callout.png`);

  // revoke: find invite row with label J5审计测试, click 撤销 (armed), then confirm
  const revokeBtn = await chrome.js(`
    (() => {
      const items = [...document.querySelectorAll('li')];
      const row = items.find(li => li.textContent.includes('J5审计测试'));
      if (!row) return null;
      const btn = [...row.querySelectorAll('button')].find(b => b.textContent.trim() === '撤销');
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width/2, y: r.top + r.height/2 };
    })()
  `);
  results.revokeBtnFound = revokeBtn;
  if (revokeBtn) {
    await chrome.clickAt(revokeBtn.x, revokeBtn.y); // arm
    await new Promise(r => setTimeout(r, 500)); // past armDwellMs (this one has no autoArm, so armDwellMs default 0 anyway but let's be safe)
    const confirmBtn = await chrome.js(`
      (() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('确认撤销')); if(!b) return null; const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()
    `);
    results.revokeArmedFound = !!confirmBtn;
    if (confirmBtn) {
      const t1 = Date.now();
      await chrome.clickAt(confirmBtn.x, confirmBtn.y);
      let revoked = false, tRevoked = null;
      for (let i = 0; i < 150; i++) {
        const stillActive = await chrome.js(`
          (() => { const items=[...document.querySelectorAll('li')]; const row = items.find(li => li.textContent.includes('J5审计测试')); return row ? row.textContent.includes('可用') : null; })()
        `);
        if (stillActive === false) { revoked = true; tRevoked = Date.now(); break; }
        await new Promise(r => setTimeout(r, 15));
      }
      results.revokeResult = { pressToRevoked_ms: tRevoked ? tRevoked - t1 : null, revoked };
    }
  }
  await chrome.shot(`${OUT}/shots/i4-after-revoke.png`);
} catch (e) { results.errInvite = String(e); }
await save();

// --- Shared AI section ---
try {
  await chrome.goto(`${BASE}/admin#shared-ai`, '[role="tablist"]');
  await new Promise(r => setTimeout(r, 300));
  await chrome.shot(`${OUT}/shots/i5-shared-ai-section.png`);

  const fieldsMap = await chrome.js(`
    (() => {
      const labels = [...document.querySelectorAll('label')];
      const map = {};
      for (const l of labels) { const forId = l.getAttribute('for'); if (forId) map[l.textContent.trim()] = forId; }
      return map;
    })()
  `);
  results.sharedAiFieldsMap = fieldsMap;
  const keyId = Object.entries(fieldsMap).find(([k]) => k.includes('密钥'))?.[1];
  const urlId = Object.entries(fieldsMap).find(([k]) => k.includes('接口地址'))?.[1];
  const modelId = Object.entries(fieldsMap).find(([k]) => k.includes('模型'))?.[1];

  // try SSRF-blocked localhost URL
  if (keyId) await chrome.type(`#${keyId}`, 'sk-test-probe-key-000');
  if (urlId) await chrome.type(`#${urlId}`, 'http://127.0.0.1:8872/ok');
  if (modelId) await chrome.type(`#${modelId}`, 'gpt-4o-mini');
  const saveBtn = await chrome.js(`
    (() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim()==='保存'); if(!b) return null; const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()
  `);
  chrome.reset_requests();
  const t0 = Date.now();
  await chrome.clickAt(saveBtn.x, saveBtn.y);
  let errMsg = null, tErr = null;
  for (let i = 0; i < 150; i++) {
    const txt = await chrome.js(`(() => { const el = document.querySelector('.inlineError, [class*="inlineError"]'); return el ? el.textContent : null; })()`);
    if (txt) { errMsg = txt; tErr = Date.now(); break; }
    await new Promise(r => setTimeout(r, 15));
  }
  results.ssrfBlockedSave = {
    pressToError_ms: tErr ? tErr - t0 : null,
    errorText: errMsg,
    requests: chrome.requests().map(r=>({method:r.method,url:r.url.replace(BASE,''),status:r.status})),
  };
  await chrome.shot(`${OUT}/shots/i6-ssrf-blocked.png`);
} catch (e) { results.errSharedAi = String(e); }
await save();

// --- Audit section readability ---
try {
  await chrome.goto(`${BASE}/admin#audit`, '[role="tablist"]');
  await new Promise(r => setTimeout(r, 400));
  await chrome.shot(`${OUT}/shots/i7-audit-section.png`);
  const auditRows = await chrome.js(`
    (() => {
      const rows = [...document.querySelectorAll('ul li')];
      return rows.slice(0, 8).map(li => li.textContent.trim());
    })()
  `);
  results.auditRowsSample = auditRows;
  const hasFilterInput = await chrome.js(`!!document.querySelector('#audit-panel input, [aria-label="操作记录"] input')`);
  results.auditHasFilter = hasFilterInput;
} catch (e) { results.errAudit = String(e); }
await save();

results.consoleErrors = chrome.console_errors();
await save();
await chrome.close();
console.log(JSON.stringify(results, null, 2));
