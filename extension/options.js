'use strict';

const DEFAULT_WORKBENCH = 'https://vt.0798520.xyz';
const $ = (selector) => document.querySelector(selector);

function status(message, type = '') {
  const node = $('#status');
  node.textContent = message;
  node.className = `status ${type}`;
  node.setAttribute('role', type === 'error' ? 'alert' : 'status');
  node.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
}

function normaliseBase(value) {
  const url = new URL(value.trim() || DEFAULT_WORKBENCH);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入不含账号密码的 http(s) 工作台地址。');
  return url.origin;
}

async function load() {
  const settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
  $('#workbench-base').value = settings.workbenchBase;
  $('#import-token').value = settings.importToken;
}

$('#settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const save = $('#save');
  save.disabled = true;
  save.setAttribute('aria-busy', 'true');
  try {
    const base = normaliseBase($('#workbench-base').value);
    const token = $('#import-token').value.trim();
    if (!token) throw new Error('请先粘贴工作台生成的导入令牌。');
    const origin = `${base}/*`;
    const permitted = await chrome.permissions.contains({ origins: [origin] });
    if (!permitted && !(await chrome.permissions.request({ origins: [origin] }))) {
      throw new Error('需要允许扩展访问此工作台地址，才能导入字幕。');
    }
    await chrome.storage.local.set({ workbenchBase: base, importToken: token });
    $('#workbench-base').value = base;
    status('已保存。现在可以粘贴 YouTube、B 站或抖音链接，也可以直接导入当前视频页。', 'success');
  } catch (error) {
    status(error.message || '保存失败。', 'error');
  } finally {
    save.disabled = false;
    save.setAttribute('aria-busy', 'false');
  }
});

load().catch(() => status('无法读取扩展设置。', 'error'));
