/* AI 设置全局共享组件:自带弹层与样式。
 * 任何页面引入本文件后,给任意按钮加 data-ai-settings 属性即可打开设置。
 * 对外接口:window.VTAI = { headers(), load(), open() }
 *
 * 两种模式(0.8.2):
 *  - 站长(admin):此弹窗即「全站共享 AI」编辑器 —— 保存写服务器(PUT /api/admin/shared-ai),
 *    自动流水线与未配 key 的朋友都用它;key 只出浏览器→服务器一次,GET 永不回显,留空=不改。
 *  - 朋友(非 admin):个人 BYOK,配置存浏览器 localStorage,经 X-AI-* 头转发;不填则用站长共享。
 *
 * 交互约定(0.7.1 体检后定下,别回退):
 *  - 点遮罩不关闭(误触+框内选字拖出都会触发 click,只做一个"提醒抖动");Esc 与「关闭」才退出
 *  - 有未保存修改时,关闭需二次确认(按钮变「放弃修改」)
 *  - 「清除/取消共享」是破坏性操作,必须二次确认,4 秒不点自动复原
 *  - 保存/测试前统一清洗输入:去 Bearer 前缀、去空白、裸域名补 https://、去尾斜杠与误粘的 /chat/completions
 */
(() => {
  'use strict';
  const KEY = 'vt_ai_config';

  function load() {
    try {
      const c = JSON.parse(localStorage.getItem(KEY) || 'null');
      return c && c.key ? c : null;
    } catch (_) { return null; }
  }

  function headers() {
    const c = load();
    if (!c) return {};
    const h = { 'X-AI-Key': c.key };
    if (c.base_url) h['X-AI-Base-URL'] = c.base_url;
    if (c.model) h['X-AI-Model'] = c.model;
    return h;
  }

  // 角色与配置状态:每次打开弹窗时刷新
  let isAdmin = false;
  let sharedAI = null;   // 非站长:来自 /api/health 的 shared_ai(仅用于"正在用共享"提示)
  let sharedCfg = null;  // 站长:来自 /api/admin/shared-ai 的 {enabled,base_url,model,has_key}

  async function loadRole() {
    try { const me = await (await fetch('/api/me')).json(); isAdmin = Boolean(me && me.role === 'admin'); }
    catch (_) { isAdmin = false; }
  }
  async function loadSharedAI() {
    try { const data = await (await fetch('/api/health')).json(); sharedAI = data.shared_ai && data.shared_ai.enabled ? data.shared_ai : null; }
    catch (_) { sharedAI = null; }
  }
  async function loadAdminShared() {
    try { sharedCfg = await (await fetch('/api/admin/shared-ai')).json(); }
    catch (_) { sharedCfg = null; }
  }

  // ---- 输入清洗 ----
  function cleanKey(raw) {
    return (raw || '').trim().replace(/^bearer\s+/i, '').replace(/\s+/g, '');
  }
  function normalizeBase(raw) {
    let s = (raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s) && /^[\w.-]+\.[a-z]{2,}([/:]|$)/i.test(s)) s = 'https://' + s;
    s = s.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
    // 裸域名自动补 /v1(与 Cherry Studio 等客户端同习惯);写了路径的一律尊重原样
    try { const u = new URL(s); if (!u.pathname || u.pathname === '/') s += '/v1'; } catch (_) { /* 非法地址交给 validate 拦 */ }
    return s;
  }

  const EYE_ON = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7.5 11-7.5S23 12 23 12s-4 7.5-11 7.5S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.4 10.4 0 0 1 12 19.5C5 19.5 1 12 1 12a19.7 19.7 0 0 1 5.06-5.94"/><path d="M9.9 4.74A10.6 10.6 0 0 1 12 4.5c7 0 11 7.5 11 7.5a19.8 19.8 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

  const CSS = `
.vtai-overlay{position:fixed;inset:0;background:rgba(15,23,42,.45);backdrop-filter:blur(5px);-webkit-backdrop-filter:blur(5px);display:flex;align-items:center;justify-content:center;z-index:1000;padding:20px;animation:vtai-fade .18s ease}
.vtai-overlay[hidden]{display:none}
@keyframes vtai-fade{from{opacity:0}}
@keyframes vtai-rise{from{opacity:0;transform:translateY(10px) scale(.985)}}
@keyframes vtai-bump{35%{transform:scale(1.012)}}
.vtai-card{background:#fff;border:1px solid #e5e9f2;border-radius:16px;padding:24px 26px;width:100%;max-width:430px;box-shadow:0 2px 4px rgba(15,23,42,.06),0 24px 60px rgba(15,23,42,.22);display:grid;gap:11px;animation:vtai-rise .22s ease}
.vtai-card.vtai-attn{animation:vtai-bump .18s ease}
.vtai-card h2{font-size:16px;margin:0;display:flex;align-items:center;gap:8px;color:#0f172a}
.vtai-card h2 small{font-weight:400;color:#6b7280;font-size:12px}
.vtai-card label{font-size:12px;color:#334155;display:grid;gap:4px;font-weight:600}
.vtai-card input{padding:9px 12px;border:1px solid #d7dde8;border-radius:10px;font-size:14px;font-weight:400;width:100%;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.vtai-card input:hover{border-color:#b9c2d2}
.vtai-card input:focus{border-color:#2563eb;outline:none;box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.vtai-admin{font-size:12px;color:#1d4ed8;background:#eef4ff;border:1px solid #dbe6ff;border-radius:9px;padding:8px 11px;margin:0;line-height:1.5}
.vtai-admin[hidden]{display:none}
.vtai-keywrap{position:relative;display:block}
.vtai-keywrap input{padding-right:42px}
.vtai-eye{position:absolute;right:5px;top:50%;transform:translateY(-50%);border:0;background:transparent;cursor:pointer;padding:6px;border-radius:8px;color:#64748b;display:flex;align-items:center}
.vtai-eye:hover{color:#0f172a;background:#eef2f8}
.vtai-eye svg{display:block}
.vtai-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;letter-spacing:.2px}
.vtai-preview{font-size:11px;color:#94a3b8;font-weight:400;word-break:break-all;min-height:13px}
.vtai-hint{font-size:12px;color:#6b7280;margin:0;line-height:1.5}
.vtai-status{font-size:12px;color:#475569;min-height:16px;line-height:1.5}
.vtai-status.vtai-ok{color:#16a34a}
.vtai-status.vtai-err{color:#dc2626}
.vtai-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.vtai-actions button{padding:8px 14px;border-radius:10px;font-size:13px;cursor:pointer;border:1px solid #d7dde8;background:#fff;font-weight:600;color:#334155;transition:background .15s,filter .15s,transform .12s}
.vtai-actions button:active{transform:translateY(1px)}
.vtai-actions button:disabled{opacity:.55;cursor:default}
.vtai-actions .vtai-primary{background:linear-gradient(180deg,#3b76f2,#2563eb);border-color:#2563eb;color:#fff;font-weight:600;box-shadow:0 1px 2px rgba(37,99,235,.28),0 4px 14px rgba(37,99,235,.18)}
.vtai-actions button:hover:not(:disabled){filter:brightness(.96)}
#vtai-clear{margin-right:auto;color:#dc2626;border-color:#efcaca}
#vtai-clear:hover:not(:disabled){background:#fef2f2;filter:none}
#vtai-clear.vtai-armed{background:#dc2626;border-color:#dc2626;color:#fff}
#vtai-close.vtai-warn{color:#b45309;border-color:#ecc98f;background:#fffaf1}
.vtai-toast{position:fixed;bottom:20px;right:20px;transform:translateY(14px);background:#16a34a;color:#fff;padding:11px 16px;border-radius:9px;font-size:13px;z-index:1100;opacity:0;transition:opacity .25s ease,transform .25s ease;box-shadow:0 10px 30px rgba(0,0,0,.22);pointer-events:none}
.vtai-toast.vtai-show{opacity:1;transform:translateY(0)}
@media(prefers-reduced-motion:reduce){.vtai-overlay,.vtai-card{animation:none}}
`;

  function flash(message) {
    const t = document.createElement('div');
    t.className = 'vtai-toast';
    t.textContent = message;
    document.body.append(t);
    requestAnimationFrame(() => t.classList.add('vtai-show'));
    setTimeout(() => { t.classList.remove('vtai-show'); setTimeout(() => t.remove(), 300); }, 2200);
  }

  let overlay = null;
  let lastFocus = null;

  function ensureModal() {
    if (overlay) return;
    const style = document.createElement('style');
    style.id = 'vtai-style';
    style.textContent = CSS;
    document.head.append(style);

    overlay = document.createElement('div');
    overlay.className = 'vtai-overlay';
    overlay.hidden = true;
    overlay.innerHTML = `
      <div class="vtai-card" role="dialog" aria-modal="true" aria-label="AI 设置">
        <h2>⚙ <span id="vtai-title">AI 设置</span><small id="vtai-subtitle">（全站生效）</small></h2>
        <p class="vtai-admin" id="vtai-admin-note" hidden>你是站长：这里的配置就是<strong>全站共享 AI</strong> —— 自动流水线和未填 key 的朋友都用它。</p>
        <label>接口地址（OpenAI 兼容）<input id="vtai-base" type="text" inputmode="url" placeholder="https://api.deepseek.com/v1" autocomplete="off" spellcheck="false"><span class="vtai-preview" id="vtai-preview"></span></label>
        <label>模型名<input id="vtai-model" type="text" placeholder="deepseek-chat" autocomplete="off" spellcheck="false"></label>
        <label>API Key<span class="vtai-keywrap"><input id="vtai-key" type="password" placeholder="sk-…" autocomplete="new-password" spellcheck="false"><button type="button" id="vtai-eye" class="vtai-eye" aria-label="显示 Key" aria-pressed="false" title="显示 / 隐藏 Key">${EYE_ON}</button></span></label>
        <p class="vtai-hint" id="vtai-hint"></p>
        <div class="vtai-status" id="vtai-status" role="status" aria-live="polite"></div>
        <div class="vtai-actions">
          <button type="button" id="vtai-clear">清除</button>
          <button type="button" id="vtai-test">测试连接</button>
          <button type="button" id="vtai-close">关闭</button>
          <button type="button" id="vtai-save" class="vtai-primary">保存</button>
        </div>
      </div>`;
    document.body.append(overlay);

    const $ = (s) => overlay.querySelector(s);
    const card = $('.vtai-card');
    const statusNode = $('#vtai-status');
    const closeBtn = $('#vtai-close');
    const clearBtn = $('#vtai-clear');
    const status = (text, kind) => {
      statusNode.textContent = text;
      statusNode.classList.toggle('vtai-ok', kind === 'ok');
      statusNode.classList.toggle('vtai-err', kind === 'err');
    };

    const HINT_PERSONAL = '这里是「进阶选项」：填了个人 key，「生成总结 / 问答 / 翻译 / 智能分段」就优先用你自己的额度和模型；不填则使用站长共享 AI（若已配置）。个人 key 只保存在你自己的浏览器里，服务器不存储、不记录。';
    const HINT_ADMIN = 'Key 存在服务器（供自动流水线与朋友共用），页面上永不回显；若已配置，留空=只改模型/地址、不动 key。想换 key 再填新的即可。';

    // ---- 未保存修改的指纹,决定关闭是否需要二次确认 ----
    let snapshot = '';
    const fingerprint = () => JSON.stringify([$('#vtai-base').value.trim(), $('#vtai-model').value.trim(), $('#vtai-key').value.trim()]);
    const isDirty = () => fingerprint() !== snapshot;

    let discardArmed = false;
    function disarmDiscard() {
      discardArmed = false;
      closeBtn.textContent = '关闭';
      closeBtn.classList.remove('vtai-warn');
    }
    function attemptClose() {
      if (!isDirty() || discardArmed) { close(); return; }
      discardArmed = true;
      closeBtn.textContent = '放弃修改';
      closeBtn.classList.add('vtai-warn');
      status('有未保存的修改：再点一次「放弃修改」（或再按 Esc）直接退出，想保留就点「保存」', 'err');
    }

    let clearArmed = false;
    let clearTimer = 0;
    const clearLabel = () => (isAdmin ? '取消共享' : '清除');
    function disarmClear() {
      clearArmed = false;
      clearTimeout(clearTimer);
      clearBtn.textContent = clearLabel();
      clearBtn.classList.remove('vtai-armed');
    }

    // 和 Cherry Studio 一样,实时亮出最终会请求的完整地址,路径坑当场现形
    function updatePreview() {
      const v = $('#vtai-base').value.trim();
      $('#vtai-preview').textContent = v ? `实际请求：${normalizeBase(v)}/chat/completions` : '';
    }

    function refresh() {
      if (isAdmin) {
        status(sharedCfg && sharedCfg.enabled
          ? `全站共享 AI 已配置：${sharedCfg.model || '默认模型'} @ ${sharedCfg.base_url || '默认地址'}（已存 key）。朋友零配置即可用。`
          : '尚未配置全站共享 AI。填好保存后，自动流水线和朋友都会用它。');
        return;
      }
      const c = load();
      if (c) { status(`当前：使用你自己的 key（${c.model || '默认模型'} @ ${c.base_url || '默认地址'}）`); return; }
      status(sharedAI
        ? `当前：未填个人 key——使用站长共享 AI${sharedAI.model ? `（${sharedAI.model}）` : ''}；填了则优先用你自己的。`
        : '当前：未配置。「生成总结 / 问答 / 翻译 / 智能分段」都需要你自己的 key 才能用。');
    }

    function setEye(show) {
      const input = $('#vtai-key');
      const eye = $('#vtai-eye');
      input.type = show ? 'text' : 'password';
      input.classList.toggle('vtai-mono', show);
      eye.innerHTML = show ? EYE_OFF : EYE_ON;
      eye.setAttribute('aria-pressed', String(show));
      eye.setAttribute('aria-label', show ? '隐藏 Key' : '显示 Key');
    }

    // 把清洗后的值写回输入框:所见即所存
    function tidyFields() {
      const key = cleanKey($('#vtai-key').value);
      const base = normalizeBase($('#vtai-base').value);
      const model = $('#vtai-model').value.trim();
      $('#vtai-key').value = key;
      $('#vtai-base').value = base;
      $('#vtai-model').value = model;
      return { key, base, model };
    }

    function validateBase(cfg) {
      if (cfg.base && !/^https?:\/\//i.test(cfg.base)) { status('接口地址要以 http:// 或 https:// 开头', 'err'); $('#vtai-base').focus(); return false; }
      return true;
    }
    function validate(cfg) {
      if (!cfg.key) { status('Key 为空——如需删除已保存的配置请点「清除」', 'err'); $('#vtai-key').focus(); return false; }
      return validateBase(cfg);
    }

    async function saveShared(cfg) {
      // 站长:写服务器全站共享。首次必须带 key;已配置则可留空只改模型/地址。
      if (!cfg.key && !(sharedCfg && sharedCfg.has_key)) { status('首次设置全站共享 AI 需要填写 API Key', 'err'); $('#vtai-key').focus(); return; }
      if (!validateBase(cfg)) return;
      const btn = $('#vtai-save'); btn.disabled = true; btn.textContent = '保存中…';
      try {
        const resp = await fetch('/api/admin/shared-ai', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: cfg.key, base_url: cfg.base, model: cfg.model }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) { status(`✗ 保存失败：${data.detail || 'HTTP ' + resp.status}`, 'err'); return; }
        sharedCfg = data;
        // 缓存到浏览器,供站长本人在详情页手动操作/测试(个人 key 优先级最高)
        if (cfg.key) { try { localStorage.setItem(KEY, JSON.stringify({ key: cfg.key, base_url: cfg.base, model: cfg.model })); } catch (_) { /* 存储不可用不致命 */ } }
        snapshot = fingerprint();
        close();
        flash('已设为全站共享 AI');
      } catch (err) {
        status(`✗ 网络错误：${err && err.message ? err.message : err}`, 'err');
      } finally {
        btn.disabled = false; btn.textContent = '保存';
      }
    }

    function save() {
      const cfg = tidyFields();
      if (isAdmin) { saveShared(cfg); return; }
      if (!validate(cfg)) return;
      try { localStorage.setItem(KEY, JSON.stringify({ key: cfg.key, base_url: cfg.base, model: cfg.model })); } catch (_) { status('浏览器存储不可用', 'err'); return; }
      snapshot = fingerprint();
      close();               // 保存即退出,不赖在原地
      flash('AI 配置已保存');  // 非阻塞提示,2 秒自散
    }

    async function testConnection() {
      const cfg = tidyFields();
      const hasShared = Boolean(sharedAI) || Boolean(sharedCfg && sharedCfg.has_key);
      const usingShared = !cfg.key && hasShared;
      if (!usingShared && !validate(cfg)) return;
      const btn = $('#vtai-test');
      btn.disabled = true;
      btn.textContent = '测试中…';
      const sharedModel = (sharedCfg && sharedCfg.model) || (sharedAI && sharedAI.model) || '';
      status(usingShared
        ? `正在测试共享 AI${sharedModel ? `（${sharedModel}）` : ''} …`
        : `正在连接 ${cfg.model || '默认模型'} @ ${cfg.base || '默认地址'} …`);
      try {
        const h = {};
        if (cfg.key) h['X-AI-Key'] = cfg.key;
        if (cfg.base) h['X-AI-Base-URL'] = cfg.base;
        if (cfg.model) h['X-AI-Model'] = cfg.model;
        const resp = await fetch('/api/ai/test', { method: 'POST', headers: h });
        const data = await resp.json().catch(() => ({}));
        if (resp.ok && data.ok) status(`✓ ${data.shared ? '共享 AI ' : ''}连接正常：${data.model}（${(data.latency_ms / 1000).toFixed(1)} 秒）${data.shared ? '——不填 key 也能直接用全部 AI 功能' : '——可以放心保存了'}`, 'ok');
        else status(`✗ 连接失败：${data.detail || 'HTTP ' + resp.status}`, 'err');
      } catch (err) {
        status(`✗ 网络错误：${err && err.message ? err.message : err}`, 'err');
      } finally {
        btn.disabled = false;
        btn.textContent = '测试连接';
      }
    }

    async function doClear() {
      disarmClear();
      if (isAdmin) {
        try { await fetch('/api/admin/shared-ai', { method: 'DELETE' }); } catch (_) { /* 网络失败也继续清本地 */ }
        try { localStorage.removeItem(KEY); } catch (_) { /* ignore */ }
        await loadAdminShared();
        $('#vtai-base').value = ''; $('#vtai-model').value = ''; $('#vtai-key').value = '';
        snapshot = fingerprint(); disarmDiscard(); applyMode();
        flash('已取消全站共享 AI');
        return;
      }
      localStorage.removeItem(KEY);
      $('#vtai-base').value = ''; $('#vtai-model').value = ''; $('#vtai-key').value = '';
      snapshot = fingerprint(); disarmDiscard(); refresh();
      flash('已清除 AI 配置');
    }

    // 点遮罩不再关闭(误触会丢输入;框内选字拖到框外松手也会触发 click)——只轻抖一下卡片示意
    overlay.addEventListener('mousedown', (e) => {
      if (e.target !== overlay) return;
      card.classList.remove('vtai-attn');
      void card.offsetWidth;
      card.classList.add('vtai-attn');
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !overlay.hidden) attemptClose(); });
    // Tab 圈在弹窗里,不跑到底下的页面去
    overlay.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const items = Array.from(overlay.querySelectorAll('input, button')).filter((el) => !el.disabled);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    // 三个输入框里按回车即保存(避开中文输入法的候选确认)
    overlay.querySelectorAll('input').forEach((el) => {
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(); } });
      el.addEventListener('input', () => { disarmDiscard(); disarmClear(); refresh(); updatePreview(); });
    });
    $('#vtai-eye').addEventListener('mousedown', (e) => e.preventDefault()); // 不抢输入框焦点
    $('#vtai-eye').onclick = () => setEye($('#vtai-key').type === 'password');
    closeBtn.onclick = attemptClose;
    $('#vtai-save').onclick = save;
    $('#vtai-test').onclick = testConnection;
    clearBtn.onclick = () => {
      if (!clearArmed) {
        clearArmed = true;
        clearBtn.textContent = isAdmin ? '确认取消共享？' : '确认清除？';
        clearBtn.classList.add('vtai-armed');
        status(isAdmin ? '将取消全站共享 AI（服务器上的 key 一并删除），4 秒内再点一次确认' : '将删除浏览器里保存的 key（不可恢复），4 秒内再点一次确认', 'err');
        clearTimer = setTimeout(() => { disarmClear(); refresh(); }, 4000);
        return;
      }
      doClear();
    };

    // 根据当前角色/共享状态调整弹窗外观与预填(loadRole/loadShared 之后调用)
    function applyMode() {
      $('#vtai-title').textContent = isAdmin ? '共享模型（全站 AI）' : 'AI 设置';
      $('#vtai-subtitle').textContent = isAdmin ? '（站长设置）' : '（全站生效）';
      $('#vtai-admin-note').hidden = !isAdmin;
      $('#vtai-hint').textContent = isAdmin ? HINT_ADMIN : HINT_PERSONAL;
      $('#vtai-save').textContent = '保存';
      if (isAdmin) {
        const c = sharedCfg && sharedCfg.enabled ? sharedCfg : {};
        $('#vtai-base').value = c.base_url || '';
        $('#vtai-model').value = c.model || '';
        $('#vtai-key').value = '';
        $('#vtai-key').placeholder = (sharedCfg && sharedCfg.has_key) ? '已配置（留空=不改，如需更换再填新 key）' : 'sk-…';
      } else {
        const c = load() || {};
        $('#vtai-base').value = c.base_url || '';
        $('#vtai-model').value = c.model || '';
        $('#vtai-key').value = c.key || '';
        $('#vtai-key').placeholder = 'sk-…';
      }
      setEye(false);
      disarmDiscard();
      disarmClear();
      snapshot = fingerprint();
      refresh();
      updatePreview();
    }

    overlay._applyMode = applyMode;
  }

  async function open() {
    ensureModal();
    lastFocus = document.activeElement;
    overlay.hidden = false;
    overlay._applyMode();  // 先按上次已知角色即时呈现,避免空白
    overlay.querySelector('#vtai-key').focus();
    await loadRole();
    if (isAdmin) { await loadAdminShared(); } else { await loadSharedAI(); }
    if (!overlay.hidden) overlay._applyMode();  // 载入完成后按真实角色/共享状态重排
  }

  function close() {
    if (!overlay) return;
    overlay.hidden = true;
    if (lastFocus && typeof lastFocus.focus === 'function') { try { lastFocus.focus(); } catch (_) { /* 触发元素可能已不在 */ } }
  }

  document.addEventListener('click', (e) => {
    const trigger = e.target.closest('[data-ai-settings]');
    if (trigger) { e.preventDefault(); open(); }
  });

  window.VTAI = { headers, load, open };
})();
