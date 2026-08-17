(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const form = $('account-form');
  const submit = $('submit');
  const submitLabel = submit.querySelector('span');
  const message = $('message');
  const params = new URLSearchParams(location.search);
  const rawNext = params.get('next') || '/';
  const next = /^\/(?![\/\\])/.test(rawNext) ? rawNext : '/';
  const requestedMode = params.get('mode');
  let mode = requestedMode === 'change' || requestedMode === 'register' ? requestedMode : 'login';

  function showMessage(text, success = false) {
    message.textContent = text;
    message.className = `message ${text ? (success ? 'success' : 'error') : ''}`;
  }

  function setBusy(busy) {
    submit.disabled = busy;
    submit.setAttribute('aria-busy', String(busy));
  }

  function resetPasswordVisibility() {
    document.querySelectorAll('[data-reveal]').forEach((button) => {
      const input = $(button.dataset.reveal);
      input.type = 'password';
      button.textContent = '显示';
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', `显示${input.id === 'password' ? '密码' : input.id === 'new-password' ? '新密码' : '确认密码'}`);
    });
  }

  function installAuthOptics() {
    const panel = document.querySelector('.account-panel');
    if (!panel || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    let point = null;
    const paint = () => {
      frame = 0;
      if (!point) return;
      const rect = panel.getBoundingClientRect();
      const x = Math.max(0, Math.min(100, ((point.clientX - rect.left) / rect.width) * 100));
      const y = Math.max(0, Math.min(100, ((point.clientY - rect.top) / rect.height) * 100));
      panel.style.setProperty('--auth-glow-x', `${x.toFixed(1)}%`);
      panel.style.setProperty('--auth-glow-y', `${y.toFixed(1)}%`);
    };
    panel.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch') return;
      point = event;
      if (!frame) frame = requestAnimationFrame(paint);
    }, { passive: true });
    panel.addEventListener('pointerleave', () => {
      point = null;
      panel.style.setProperty('--auth-glow-x', '68%');
      panel.style.setProperty('--auth-glow-y', '0%');
    });
  }

  function setMode(value) {
    mode = value;
    document.body.dataset.mode = mode;
    showMessage('');
    resetPasswordVisibility();
    document.querySelectorAll('#tabs [data-mode]').forEach((button) => {
      const active = button.dataset.mode === mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    });
    $('tabs').hidden = mode === 'change';
    $('email-field').hidden = mode === 'change';
    $('new-password-field').hidden = mode !== 'change';
    $('logout').hidden = mode !== 'change';
    $('new-password').required = mode === 'change';
    $('confirm-password').required = mode === 'change';
    $('password-label').textContent = mode === 'change' ? '临时密码' : '密码';
    $('password').autocomplete = mode === 'login' ? 'current-password' : mode === 'register' ? 'new-password' : 'current-password';
    $('password-hint').hidden = mode === 'change';
    $('account-kicker').textContent = mode === 'register' ? '加入工作台' : mode === 'change' ? '保护你的账号' : '欢迎回来';
    $('form-title').textContent = mode === 'register' ? '申请一个私人账号' : mode === 'change' ? '设置新的登录密码' : '进入你的工作台';
    $('tip').textContent = mode === 'register' ? '提交申请后，管理员审核通过即可登录。' : mode === 'change' ? '管理员已重置密码。继续前，请设置自己的新密码。' : '使用已获准的邮箱账号登录。';
    submitLabel.textContent = mode === 'register' ? '提交申请' : mode === 'change' ? '保存并继续' : '登录';
    $('email').required = mode !== 'change';
  }

  const modeTabs = [...document.querySelectorAll('#tabs [data-mode]')];
  modeTabs.forEach((button) => button.addEventListener('click', () => setMode(button.dataset.mode)));
  $('tabs').addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const current = modeTabs.findIndex((button) => button.classList.contains('active'));
    const nextIndex = event.key === 'ArrowRight' ? (current + 1) % modeTabs.length : (current - 1 + modeTabs.length) % modeTabs.length;
    setMode(modeTabs[nextIndex].dataset.mode);
    modeTabs[nextIndex].focus();
  });
  document.querySelectorAll('[data-reveal]').forEach((button) => button.addEventListener('click', () => {
    const input = $(button.dataset.reveal);
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    button.textContent = reveal ? '隐藏' : '显示';
    button.setAttribute('aria-pressed', String(reveal));
    button.setAttribute('aria-label', `${reveal ? '隐藏' : '显示'}${input.id === 'password' ? '密码' : input.id === 'new-password' ? '新密码' : '确认密码'}`);
    input.focus({ preventScroll: true });
  }));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    showMessage('');
    if (!form.reportValidity()) return;
    setBusy(true);
    try {
      const endpoint = mode === 'register' ? '/api/register' : mode === 'change' ? '/api/change-password' : '/api/login';
      const payload = mode === 'change'
        ? { current_password: $('password').value, new_password: $('new-password').value }
        : { email: $('email').value.trim(), password: $('password').value };
      if (mode === 'change' && $('new-password').value !== $('confirm-password').value) throw new Error('两次输入的新密码不一致');
      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.detail || `请求失败 (${response.status})`);
      if (mode === 'register') {
        showMessage(body.detail || '申请已提交，请等待管理员审核。', true);
        form.reset();
        resetPasswordVisibility();
        return;
      }
      if (mode === 'login' && body.user && body.user.must_change_password) {
        setMode('change');
        $('password').focus();
        return;
      }
      location.href = next;
    } catch (error) {
      showMessage(error.message);
    } finally {
      setBusy(false);
    }
  });

  $('logout').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' });
    location.href = '/login';
  });

  installAuthOptics();
  setMode(mode);
})();
