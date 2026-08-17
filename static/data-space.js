(() => {
  'use strict';

  const overlay = document.getElementById('data-space-overlay');
  if (!overlay) return;

  const dialog = overlay.querySelector('.data-space-dialog');
  const closeButton = overlay.querySelector('.data-space-close');
  const total = document.getElementById('data-space-total');
  const count = document.getElementById('data-space-count');
  const files = document.getElementById('data-space-files');
  const data = document.getElementById('data-space-data');
  const nextExpiry = document.getElementById('retention-next');
  const status = document.getElementById('data-space-status');
  const navUsage = document.getElementById('nav-space-usage');
  const cleanupExpired = document.getElementById('cleanup-expired');
  const cleanupFinished = document.getElementById('cleanup-finished');
  const retentionInputs = [...overlay.querySelectorAll('input[name="retention-days"]')];
  const openButtons = [...document.querySelectorAll('[data-space-settings]')];
  let lastFocus = null;
  let summary = null;
  let cleanupArmed = false;
  let cleanupArmTimer = null;

  function formatBytes(value) {
    const bytes = Math.max(0, Number(value) || 0);
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let amount = bytes;
    let index = -1;
    do {
      amount /= 1024;
      index += 1;
    } while (amount >= 1024 && index < units.length - 1);
    return `${amount >= 10 ? amount.toFixed(1) : amount.toFixed(2)} ${units[index]}`;
  }

  function formatDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('zh-CN', {
      month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(date);
  }

  async function request(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
    if (response.status === 401) {
      location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
      throw new Error('需要登录');
    }
    if (response.ok) return response.json();
    let message = `请求失败（${response.status}）`;
    try {
      const body = await response.json();
      message = body.detail || message;
    } catch (_) { /* keep status */ }
    throw new Error(message);
  }

  function setStatus(message = '', type = '') {
    status.textContent = message;
    status.className = `data-space-status${type ? ` ${type}` : ''}`;
  }

  function render(value) {
    summary = value;
    total.textContent = formatBytes(value.total_bytes);
    files.textContent = formatBytes(value.file_bytes);
    data.textContent = formatBytes(value.data_bytes);
    navUsage.textContent = formatBytes(value.total_bytes);
    document.querySelectorAll('#header-space-usage').forEach((node) => { node.textContent = formatBytes(value.total_bytes); });
    const parts = [`${value.task_count} 个任务`];
    if (value.active_count) parts.push(`${value.active_count} 个处理中`);
    if (value.expired_count) parts.push(`${value.expired_count} 个可清理`);
    count.textContent = parts.join('，');
    retentionInputs.forEach((input) => { input.checked = Number(input.value) === value.retention_days; });
    const expiry = formatDate(value.next_expiry_at);
    nextExpiry.textContent = expiry
      ? `下一项任务预计在 ${expiry} 到期。进行中的任务不会被清理。`
      : `任务完成后保存 ${value.retention_days} 天。进行中的任务不会被清理。`;
    cleanupExpired.disabled = !value.expired_count;
    cleanupExpired.textContent = value.expired_count ? `清理 ${value.expired_count} 个已过期任务` : '暂无已过期数据';
    cleanupFinished.disabled = !value.finished_count;
  }

  function setBusy(busy) {
    [...retentionInputs, cleanupExpired, cleanupFinished].forEach((control) => {
      control.disabled = busy || (control === cleanupExpired && summary && !summary.expired_count)
        || (control === cleanupFinished && summary && !summary.finished_count);
    });
    overlay.setAttribute('aria-busy', String(busy));
  }

  async function loadSummary({ quiet = false } = {}) {
    if (!quiet) setStatus('正在读取空间占用');
    try {
      const value = await request('/api/storage');
      render(value);
      if (!quiet) setStatus('空间信息已更新', 'success');
      return value;
    } catch (error) {
      navUsage.textContent = '读取失败';
      if (!quiet) setStatus(error.message || '无法读取空间信息', 'error');
      throw error;
    }
  }

  function resetCleanupConfirmation() {
    cleanupArmed = false;
    if (cleanupArmTimer) window.clearTimeout(cleanupArmTimer);
    cleanupArmTimer = null;
    cleanupFinished.classList.remove('armed');
    cleanupFinished.textContent = '删除全部已完成数据';
  }

  async function updateRetention(days) {
    setBusy(true);
    setStatus(`正在设置为保存 ${days} 天`);
    try {
      render(await request('/api/storage', {
        method: 'PATCH', body: JSON.stringify({ retention_days: days }),
      }));
      setStatus(`以后完成的任务会按 ${days} 天保存，现有任务也按新期限计算。`, 'success');
    } catch (error) {
      if (summary) render(summary);
      setStatus(error.message || '保存期限设置失败', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function runCleanup(mode) {
    resetCleanupConfirmation();
    setBusy(true);
    setStatus(mode === 'expired' ? '正在清理已过期数据' : '正在删除已完成数据');
    try {
      const body = await request('/api/storage/cleanup', {
        method: 'POST', body: JSON.stringify({ mode }),
      });
      render(body.storage);
      const deleted = Array.isArray(body.result.deleted) ? body.result.deleted.length : 0;
      const failed = Number(body.result.failed_count) || 0;
      const freed = formatBytes(body.result.freed_bytes);
      if (failed) setStatus(`已删除 ${deleted} 个任务，另有 ${failed} 个未能清理，请稍后重试。`, 'error');
      else setStatus(deleted ? `已删除 ${deleted} 个任务，释放 ${freed}。` : '没有需要清理的数据。', 'success');
      if (deleted) window.dispatchEvent(new CustomEvent('vt:tasks-changed'));
    } catch (error) {
      setStatus(error.message || '清理失败，请稍后重试', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function openDialog(event) {
    lastFocus = event && event.currentTarget instanceof HTMLElement ? event.currentTarget : document.activeElement;
    overlay.hidden = false;
    document.body.classList.add('modal-open');
    closeButton.focus();
    setBusy(true);
    try { await loadSummary(); } catch (_) { /* status already rendered */ }
    finally { setBusy(false); }
  }

  function closeDialog() {
    resetCleanupConfirmation();
    overlay.hidden = true;
    document.body.classList.remove('modal-open');
    setStatus('');
    if (lastFocus && typeof lastFocus.focus === 'function' && !lastFocus.closest('[inert]')) lastFocus.focus();
    else {
      const menuToggle = document.getElementById('menu-toggle');
      if (menuToggle) menuToggle.focus();
    }
  }

  openButtons.forEach((button) => button.addEventListener('click', openDialog));
  closeButton.addEventListener('click', closeDialog);
  retentionInputs.forEach((input) => input.addEventListener('change', () => {
    if (input.checked) updateRetention(Number(input.value));
  }));
  cleanupExpired.addEventListener('click', () => runCleanup('expired'));
  cleanupFinished.addEventListener('click', () => {
    if (!cleanupArmed) {
      cleanupArmed = true;
      cleanupFinished.classList.add('armed');
      cleanupFinished.textContent = '再次点击，确认删除';
      setStatus('此操作会删除全部已完成和失败的任务，进行中的任务会保留。', 'error');
      cleanupArmTimer = window.setTimeout(resetCleanupConfirmation, 6000);
      return;
    }
    runCleanup('finished');
  });

  document.addEventListener('keydown', (event) => {
    if (overlay.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeDialog();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled])')];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); first.focus();
    }
  });

  loadSummary({ quiet: true }).catch(() => {});
})();
