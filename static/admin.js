(() => {
  'use strict';

  /* 站长后台。
     数据来源只有 /api/admin/*,它们按约定只返回账号元数据——没有任何用户的任务标题、
     转录、笔记或问答内容,这里也就无从显示。危险操作一律用行内二次点击确认,
     与「数据与空间」保持同一套手感,不使用浏览器原生确认弹窗。 */

  const views = ['overview', 'users', 'access', 'audit'];
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];

  const sidebar = $('#sidebar');
  const scrim = $('#sidebar-scrim');
  const menuToggle = $('#menu-toggle');
  const userList = $('#user-list');
  const auditList = $('#audit-list');
  const usersStatus = $('#users-status');
  const accessStatus = $('#access-status');
  const openInput = $('#registration-open');
  const seatInput = $('#registration-seats');
  const saveRegistration = $('#save-registration');

  let me = null;
  let overview = null;
  let registration = null;
  let armed = null;          // 当前处于「再次点击确认」状态的按钮 key
  let armedTimer = 0;
  let revealedPassword = null;  // { userId, value } —— 只存在于内存与本次渲染

  // ---- 基础工具 ----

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
      year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(date);
  }

  function relativeDate(value) {
    if (!value) return '从未';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '从未';
    const days = Math.floor((Date.now() - date.getTime()) / 86400000);
    if (days <= 0) return '今天';
    if (days === 1) return '昨天';
    if (days < 30) return `${days} 天前`;
    return formatDate(value);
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
    if (response.status === 403) throw new Error('需要管理员权限');
    if (response.status === 204) return null;
    if (response.ok) return response.json();
    let message = `请求失败（${response.status}）`;
    try {
      const body = await response.json();
      message = body.detail || message;
    } catch (_) { /* 保留状态码文案 */ }
    throw new Error(message);
  }

  function setStatus(node, message = '', type = '') {
    if (!node) return;
    node.textContent = message;
    node.className = `admin-status${type ? ` ${type}` : ''}`;
  }

  function toast(message, type = '') {
    const region = $('#toast-region');
    if (!region) return;
    const item = document.createElement('div');
    item.className = `toast${type ? ` ${type}` : ''}`;
    item.textContent = message;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', '关闭提示');
    close.addEventListener('click', () => item.remove());
    item.append(close);
    region.append(item);
    window.setTimeout(() => item.remove(), 6000);
  }

  function disarm() {
    armed = null;
    if (armedTimer) window.clearTimeout(armedTimer);
    armedTimer = 0;
  }

  // ---- 视图切换 ----

  function viewFromLocation() {
    const target = location.hash.replace('#', '');
    return views.includes(target) ? target : 'overview';
  }

  function setView(view, updateHistory = true) {
    views.forEach((name) => {
      const section = document.getElementById(`view-${name}`);
      if (section) section.hidden = name !== view;
    });
    $$('#sidebar .nav-item[data-view-target]').forEach((item) => {
      const active = item.dataset.viewTarget === view;
      item.classList.toggle('active', active);
      if (active) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    if (updateHistory && location.hash !== `#${view}`) history.pushState({ view }, '', `#${view}`);
    closeSidebar();
  }

  function closeSidebar() {
    if (!sidebar) return;
    sidebar.classList.remove('is-open');
    if (scrim) scrim.hidden = true;
    if (menuToggle) menuToggle.setAttribute('aria-expanded', 'false');
  }

  function openSidebar() {
    if (!sidebar) return;
    sidebar.classList.add('is-open');
    if (scrim) scrim.hidden = false;
    if (menuToggle) menuToggle.setAttribute('aria-expanded', 'true');
  }

  // ---- 运行概览 ----

  function renderOverview(data) {
    overview = data;
    const pending = data.accounts.users_pending;
    $('#metric-pending').textContent = String(pending);
    $('#metric-pending-note').textContent = pending ? '需要你处理' : '暂时没有申请';
    $('#metric-pending').closest('article').classList.toggle('is-alert', pending > 0);

    $('#metric-queue').textContent = String(data.queue.active);
    $('#metric-queue-note').textContent = `队列容量 ${data.queue.limit}`;

    $('#metric-disk').textContent = formatBytes(data.disk.free_bytes);
    $('#metric-disk-note').textContent = `低于 ${formatBytes(data.disk.min_free_bytes)} 会拒绝新任务`;
    $('#metric-disk').closest('article').classList.toggle('is-alert', Boolean(data.disk.below_threshold));

    $('#metric-seats').textContent = String(data.seats_left);
    $('#metric-seats-note').textContent = `上限 ${data.registration.max_users}${data.registration.open ? '' : '，注册已暂停'}`;
    $('#metric-seats').closest('article').classList.toggle('is-alert', data.seats_left === 0);

    const workers = $('#fact-workers');
    workers.textContent = data.worker.ok
      ? `${data.worker.active_workers} / ${data.worker.expected_workers}`
      : `${data.worker.active_workers} / ${data.worker.expected_workers}（心跳异常）`;
    workers.classList.toggle('is-warn', !data.worker.ok);
    $('#fact-heartbeat').textContent = data.worker.latest_heartbeat ? relativeDate(data.worker.latest_heartbeat) : '没有心跳记录';
    $('#fact-queue-split').textContent = `${data.queue.pending} 排队 / ${data.queue.processing} 处理中`;
    $('#fact-version').textContent = data.version;

    const failures = Object.entries(data.failures || {}).filter(([, count]) => count > 0);
    const list = $('#failure-list');
    list.textContent = '';
    if (!failures.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无失败任务。';
      list.append(empty);
      return;
    }
    failures.sort((a, b) => b[1] - a[1]).forEach(([source, count]) => {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = sourceLabel(source);
      const value = document.createElement('strong');
      value.textContent = String(count);
      chip.append(value);
      list.append(chip);
    });
  }

  function sourceLabel(source) {
    const labels = {
      upload: '本地上传', bilibili: 'B 站', youtube: 'YouTube', douyin: '抖音',
      transcript: '字幕导入', demo: '演示', recording: '浏览器录音',
    };
    return labels[source] || source;
  }

  // ---- 账号管理 ----

  function statusLabel(status) {
    return { approved: '已启用', pending: '待审核', rejected: '已拒绝', disabled: '已停用' }[status] || status;
  }

  function actionButton(label, { variant = '', key = '', onClick }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `button${variant ? ` ${variant}` : ''}`;
    button.textContent = label;
    if (key && armed === key) {
      button.classList.add('armed');
      button.textContent = '再次点击，确认执行';
    }
    button.addEventListener('click', onClick);
    return button;
  }

  function renderUsers(users) {
    userList.textContent = '';
    userList.setAttribute('aria-busy', 'false');
    const pendingCount = users.filter((user) => user.status === 'pending').length;
    const badge = $('#nav-pending');
    badge.textContent = String(pendingCount);
    badge.hidden = pendingCount === 0;

    const order = { pending: 0, approved: 1, disabled: 2, rejected: 3 };
    [...users]
      .sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.email.localeCompare(b.email))
      .forEach((user) => userList.append(renderUserRow(user)));
  }

  function renderUserRow(user) {
    const row = document.createElement('article');
    row.className = 'user-row';
    if (user.status === 'pending') row.classList.add('is-pending');
    const isSelf = me && user.id === me.id;
    if (isSelf) row.classList.add('is-self');

    const identity = document.createElement('div');
    identity.className = 'user-identity';
    const email = document.createElement('strong');
    email.textContent = user.email;
    const tags = document.createElement('div');
    tags.className = 'user-tags';
    tags.append(tag(user.role === 'admin' ? '站长' : '成员', `role-${user.role}`));
    tags.append(tag(statusLabel(user.status), `status-${user.status}`));
    if (user.must_change_password) tags.append(tag('待改临时密码', ''));
    if (isSelf) tags.append(tag('当前登录', ''));
    identity.append(email, tags);

    const usage = document.createElement('div');
    usage.className = 'user-usage';
    const stats = user.usage || {};
    usage.append(
      line(`占用 <b>${formatBytes(stats.total_bytes)}</b>`),
      line(`任务 <b>${stats.task_count || 0}</b> 个（${stats.active_count || 0} 进行中，${stats.expired_count || 0} 可清理）`),
      line(`最后活跃 ${relativeDate(stats.last_active_at)}`),
    );

    const actions = document.createElement('div');
    actions.className = 'user-actions';
    buildActions(actions, user, isSelf);

    row.append(identity, usage, actions);
    if (revealedPassword && revealedPassword.userId === user.id) row.append(renderTemporaryPassword(user));
    return row;
  }

  function tag(text, extra) {
    const node = document.createElement('span');
    node.className = `tag${extra ? ` ${extra}` : ''}`;
    node.textContent = text;
    return node;
  }

  function line(html) {
    const node = document.createElement('span');
    node.innerHTML = html;
    return node;
  }

  function buildActions(container, user, isSelf) {
    if (user.status === 'pending') {
      container.append(actionButton('批准', {
        variant: 'primary',
        onClick: () => changeStatus(user, 'approved', `已批准 ${user.email}`),
      }));
      container.append(actionButton('拒绝', {
        variant: 'danger',
        onClick: () => changeStatus(user, 'rejected', `已拒绝 ${user.email}`),
      }));
    } else if (user.status === 'approved') {
      if (!isSelf) {
        container.append(actionButton('停用', {
          variant: 'danger',
          onClick: () => changeStatus(user, 'disabled', `已停用 ${user.email}`),
        }));
      }
    } else {
      container.append(actionButton('恢复启用', {
        variant: 'secondary',
        onClick: () => changeStatus(user, 'approved', `已恢复 ${user.email}`),
      }));
    }

    container.append(retentionPicker(user));

    container.append(actionButton('清理过期数据', {
      variant: 'secondary',
      onClick: () => runUserAction(`/api/admin/users/${user.id}/cleanup`, 'POST', (body) => (
        body.deleted_count
          ? `已清理 ${user.email} 的 ${body.deleted_count} 个过期任务，释放 ${formatBytes(body.freed_bytes)}`
          : `${user.email} 当前没有可清理的过期数据`
      )),
    }));

    if (user.role !== 'admin' || isSelf) {
      container.append(actionButton('重置密码', {
        variant: 'secondary',
        onClick: () => resetPassword(user),
      }));
    }

    if (!isSelf) {
      container.append(actionButton('强制下线', {
        variant: 'secondary',
        onClick: () => runUserAction(`/api/admin/users/${user.id}/revoke-sessions`, 'POST',
          () => `${user.email} 的全部登录会话已失效`),
      }));
    }

    if (!isSelf && user.role !== 'admin') {
      const key = `delete:${user.id}`;
      container.append(actionButton('删除账号', {
        variant: 'danger',
        key,
        onClick: () => {
          if (armed !== key) {
            disarm();
            armed = key;
            setStatus(usersStatus, `删除会连同 ${user.email} 的全部任务、媒体和导出文件一起清除，且无法撤销。再次点击确认。`, 'error');
            armedTimer = window.setTimeout(() => { disarm(); loadUsers({ quiet: true }); }, 6000);
            loadUsers({ quiet: true });
            return;
          }
          disarm();
          runUserAction(`/api/admin/users/${user.id}`, 'DELETE', (body) => (
            `已删除 ${user.email}，同时清除 ${body.deleted_tasks} 个任务、释放 ${formatBytes(body.freed_bytes)}`
          ));
        },
      }));
    }
  }

  function retentionPicker(user) {
    const wrapper = document.createElement('label');
    wrapper.className = 'retention-picker';
    const text = document.createElement('span');
    text.textContent = '保留';
    const select = document.createElement('select');
    select.setAttribute('aria-label', `${user.email} 的数据保留期限`);
    [7, 14].forEach((days) => {
      const option = document.createElement('option');
      option.value = String(days);
      option.textContent = `${days} 天`;
      option.selected = Number(user.retention_days) === days;
      select.append(option);
    });
    select.addEventListener('change', () => {
      runUserAction(`/api/admin/users/${user.id}/retention`, 'PATCH',
        () => `${user.email} 的保留期限已改为 ${select.value} 天`,
        { retention_days: Number(select.value) });
    });
    wrapper.append(text, select);
    return wrapper;
  }

  function renderTemporaryPassword(user) {
    const note = document.createElement('p');
    note.className = 'temp-password';
    const label = document.createElement('span');
    label.textContent = `${user.email} 的临时密码（只显示这一次，请立刻转交本人）：`;
    const value = document.createElement('code');
    value.textContent = revealedPassword.value;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'button compact';
    copy.textContent = '复制';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(revealedPassword.value);
        toast('临时密码已复制到剪贴板', 'success');
      } catch (_) {
        toast('浏览器拒绝了复制，请手动选中复制', 'error');
      }
    });
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'button compact';
    dismiss.textContent = '收起';
    dismiss.addEventListener('click', () => { revealedPassword = null; loadUsers({ quiet: true }); });
    note.append(label, value, copy, dismiss);
    return note;
  }

  async function changeStatus(user, status, successMessage) {
    await runUserAction(`/api/admin/users/${user.id}/status`, 'PATCH', () => successMessage, { status });
  }

  async function runUserAction(path, method, describe, body) {
    disarm();
    setStatus(usersStatus, '正在提交…');
    try {
      const result = await request(path, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const message = describe(result || {});
      setStatus(usersStatus, message, 'success');
      toast(message, 'success');
      // 账号增删会改变已用名额,所以准入设置也要一起刷新,否则「注册与名额」会停在旧数字。
      await Promise.all([
        loadUsers({ quiet: true }), loadOverview({ quiet: true }),
        loadRegistration({ quiet: true }), loadAudit({ quiet: true }),
      ]);
    } catch (error) {
      setStatus(usersStatus, error.message || '操作失败', 'error');
      toast(error.message || '操作失败', 'error');
    }
  }

  async function resetPassword(user) {
    setStatus(usersStatus, '正在重置密码…');
    try {
      const body = await request(`/api/admin/users/${user.id}/reset-password`, { method: 'POST' });
      revealedPassword = { userId: user.id, value: body.temporary_password };
      setStatus(usersStatus, `${user.email} 的密码已重置，对方下次登录必须立即修改。`, 'success');
      await Promise.all([loadUsers({ quiet: true }), loadAudit({ quiet: true })]);
    } catch (error) {
      setStatus(usersStatus, error.message || '重置密码失败', 'error');
    }
  }

  // ---- 注册与名额 ----

  function renderRegistration(data) {
    registration = data;
    openInput.checked = Boolean(data.open);
    seatInput.value = String(data.max_users);
    $('#seat-usage').textContent = `已用 ${data.users_total} 个，剩余 ${data.seats_left} 个`;
  }

  async function submitRegistration() {
    saveRegistration.disabled = true;
    setStatus(accessStatus, '正在保存准入设置…');
    try {
      const body = await request('/api/admin/registration', {
        method: 'PATCH',
        body: JSON.stringify({ open: openInput.checked, max_users: Number(seatInput.value) }),
      });
      renderRegistration(body);
      setStatus(accessStatus, openInput.checked
        ? `公开注册已开放，名额 ${body.max_users} 个。`
        : '公开注册已暂停，新的注册请求会被明确拒绝。', 'success');
      await Promise.all([loadOverview({ quiet: true }), loadAudit({ quiet: true })]);
    } catch (error) {
      if (registration) renderRegistration(registration);
      setStatus(accessStatus, error.message || '保存失败', 'error');
    } finally {
      saveRegistration.disabled = false;
    }
  }

  // ---- 邀请链接 ----

  const INVITE_STATE = {
    active: { label: '可用', tone: '' },
    used_up: { label: '已用完', tone: 'is-spent' },
    expired: { label: '已过期', tone: 'is-spent' },
  };

  function renderInvites(list) {
    const host = $('#invite-list');
    if (!host) return;
    host.textContent = '';
    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'invite-empty';
      empty.textContent = '还没有邀请链接。生成一条发给朋友，对方注册后即可直接使用。';
      host.append(empty);
      return;
    }
    list.forEach((invite) => {
      const row = document.createElement('article');
      const state = INVITE_STATE[invite.state] || INVITE_STATE.active;
      row.className = `invite-row${state.tone ? ` ${state.tone}` : ''}`;

      const main = document.createElement('div');
      main.className = 'invite-main';
      const title = document.createElement('strong');
      title.textContent = invite.label || '无备注';
      const meta = document.createElement('small');
      const parts = [
        `${state.label} · 已用 ${invite.used_count}/${invite.max_uses}`,
        invite.expires_at ? `${formatDate(invite.expires_at)} 到期` : '永不过期',
      ];
      if (invite.used.length) parts.push(`已加入：${invite.used.map((u) => u.email).join('、')}`);
      meta.textContent = parts.join(' · ');
      main.append(title, meta);

      const key = `invite:${invite.id}`;
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'button danger';
      revoke.textContent = armed === key ? '再次点击确认' : '撤销';
      revoke.addEventListener('click', () => {
        if (armed !== key) {
          disarm();
          armed = key;
          setStatus($('#invite-status'), '撤销后这条链接立即失效，已经发出去但还没用的人将无法注册。再次点击确认。', 'error');
          armedTimer = window.setTimeout(() => { disarm(); loadInvites({ quiet: true }); }, 6000);
          loadInvites({ quiet: true });
          return;
        }
        disarm();
        revokeInvite(invite.id);
      });

      row.append(main, revoke);
      host.append(row);
    });
  }

  async function loadInvites({ quiet = false } = {}) {
    try {
      renderInvites(await request('/api/admin/invites'));
    } catch (error) {
      if (!quiet) setStatus($('#invite-status'), error.message || '无法读取邀请链接', 'error');
    }
  }

  async function createInvite() {
    const button = $('#create-invite');
    const ttl = $('#invite-ttl').value;
    button.disabled = true;
    setStatus($('#invite-status'), '正在生成…');
    try {
      const body = await request('/api/admin/invites', {
        method: 'POST',
        body: JSON.stringify({
          label: $('#invite-label').value.trim(),
          max_uses: Number($('#invite-uses').value) || 1,
          ttl_days: ttl === '' ? null : Number(ttl),
        }),
      });
      // 明文只有这一次。服务端不再回显,刷新页面就没了。
      $('#invite-link').value = `${location.origin}/login?invite=${encodeURIComponent(body.code)}`;
      $('#invite-reveal').hidden = false;
      $('#invite-label').value = '';
      setStatus($('#invite-status'), '链接已生成，请立刻复制发出。', 'success');
      await Promise.all([loadInvites({ quiet: true }), loadAudit({ quiet: true })]);
    } catch (error) {
      setStatus($('#invite-status'), error.message || '生成失败', 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function revokeInvite(inviteId) {
    try {
      await request(`/api/admin/invites/${inviteId}`, { method: 'DELETE' });
      setStatus($('#invite-status'), '已撤销，这条链接立即失效。', 'success');
      await Promise.all([loadInvites({ quiet: true }), loadAudit({ quiet: true })]);
    } catch (error) {
      setStatus($('#invite-status'), error.message || '撤销失败', 'error');
    }
  }

  async function copyInviteLink() {
    const field = $('#invite-link');
    try {
      await navigator.clipboard.writeText(field.value);
      toast('邀请链接已复制', 'success');
    } catch (_) {
      // 非安全上下文(http 直连)拿不到剪贴板,退回选中让用户自己复制。
      field.select();
      toast('请按 ⌘/Ctrl+C 复制', '');
    }
  }

  // ---- 操作记录 ----

  const AUDIT_LABELS = {
    'user.approved': '批准账号',
    'user.rejected': '拒绝账号',
    'user.disabled': '停用账号',
    'user.delete': '删除账号',
    'user.reset_password': '重置密码',
    'user.revoke_sessions': '强制下线',
    'user.retention': '调整保留期限',
    'user.cleanup': '代清理过期数据',
    'registration.update': '修改注册准入',
    'invite.create': '创建邀请链接',
    'invite.revoke': '撤销邀请链接',
    'shared_ai.update': '更新共享 AI',
    'shared_ai.clear': '取消共享 AI',
  };

  function renderAudit(entries) {
    auditList.textContent = '';
    auditList.setAttribute('aria-busy', 'false');
    if (!entries.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '还没有后台操作记录。';
      auditList.append(empty);
      return;
    }
    entries.forEach((entry) => {
      const row = document.createElement('article');
      row.className = 'audit-row';
      const title = document.createElement('strong');
      title.textContent = AUDIT_LABELS[entry.action] || entry.action;
      const time = document.createElement('time');
      time.dateTime = entry.created_at || '';
      time.textContent = formatDate(entry.created_at);
      const detail = document.createElement('p');
      const target = entry.target_email ? `对象 ${entry.target_email} · ` : '';
      detail.textContent = `${target}${entry.detail || ''}（操作者 ${entry.actor_email}）`;
      row.append(title, time, detail);
      auditList.append(row);
    });
  }

  // ---- 载入 ----

  async function loadOverview({ quiet = false } = {}) {
    try {
      renderOverview(await request('/api/admin/overview'));
    } catch (error) {
      if (!quiet) toast(error.message || '无法读取运行概览', 'error');
    }
  }

  async function loadUsers({ quiet = false } = {}) {
    try {
      renderUsers(await request('/api/admin/users'));
    } catch (error) {
      userList.setAttribute('aria-busy', 'false');
      if (!quiet) setStatus(usersStatus, error.message || '无法读取账号列表', 'error');
    }
  }

  async function loadRegistration({ quiet = false } = {}) {
    try {
      renderRegistration(await request('/api/admin/registration'));
    } catch (error) {
      if (!quiet) setStatus(accessStatus, error.message || '无法读取注册设置', 'error');
    }
  }

  async function loadAudit({ quiet = false } = {}) {
    try {
      renderAudit(await request('/api/admin/audit'));
    } catch (error) {
      auditList.setAttribute('aria-busy', 'false');
      if (!quiet) toast(error.message || '无法读取操作记录', 'error');
    }
  }

  async function loadAll() {
    revealedPassword = null;
    disarm();
    await Promise.all([loadOverview(), loadUsers(), loadRegistration(), loadInvites(), loadAudit()]);
  }

  // ---- 绑定 ----

  $$('[data-view-target]').forEach((control) => control.addEventListener('click', (event) => {
    event.preventDefault();
    setView(control.dataset.viewTarget);
  }));
  window.addEventListener('hashchange', () => setView(viewFromLocation(), false));
  window.addEventListener('popstate', () => setView(viewFromLocation(), false));

  $$('[data-refresh]').forEach((button) => button.addEventListener('click', () => {
    loadAll().then(() => toast('后台数据已刷新', 'success'));
  }));

  saveRegistration.addEventListener('click', submitRegistration);
  $('#create-invite').addEventListener('click', createInvite);
  $('#copy-invite').addEventListener('click', copyInviteLink);
  if (menuToggle) menuToggle.addEventListener('click', () => {
    if (sidebar.classList.contains('is-open')) closeSidebar();
    else openSidebar();
  });
  if (scrim) scrim.addEventListener('click', closeSidebar);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (armed) { disarm(); loadUsers({ quiet: true }); }
    closeSidebar();
  });

  setView(viewFromLocation(), false);
  request('/api/me')
    .then((user) => {
      me = user;
      $('#admin-email').textContent = user.email;
    })
    .catch(() => { /* 401 已在 request 中跳转 */ })
    .finally(loadAll);
})();
