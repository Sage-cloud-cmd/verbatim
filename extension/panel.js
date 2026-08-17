/* YouTube / 抖音页面内的转录面板。
 *
 * 为什么要有它:此前扩展只是「数据搬运工」——导入完弹个 toast,让用户自己切回工作台看结果,
 * 每看一个视频都要往返一次。面板把阅读界面搬进 YouTube 页面本身,用户不必离开当前页。
 *
 * 它还能做到工作台做不到的事:面板与播放器同页,时间戳可以直接 seek 真实 <video>,
 * 并在播放时逐句高亮跟随(工作台内嵌 iframe 拿不到播放器控制权,只能靠 ?t= 重载)。
 */

const VT_PANEL_ID = 'vt-panel-root';
let vtState = {
  segments: [],
  taskId: '',
  detailUrl: '',
  notes: '',
  chapters: [],
  tab: 'transcript',
  pollTimer: null,
  pollGeneration: 0,
  pollRequest: 0,
  pollApplied: 0,
  activeIndex: -1,
  followPlayback: true,
};

// 任务内容不能跨视频、跨账号复用；tab 和跟随播放是用户的查看偏好，保留即可。
function vtStopPolling() {
  if (vtState.pollTimer) clearInterval(vtState.pollTimer);
  vtState.pollTimer = null;
  // clearInterval does not cancel an already awaited runtime message. Give every polling
  // lifecycle a new identity so reset/complete responses cannot revive stale panel state.
  vtState.pollGeneration += 1;
  vtState.pollRequest = 0;
  vtState.pollApplied = 0;
}

function vtForgetTask(removePanel = false) {
  vtStopPolling();
  vtState = {
    ...vtState,
    segments: [],
    taskId: '',
    detailUrl: '',
    notes: '',
    chapters: [],
    activeIndex: -1,
  };
  const root = document.getElementById(VT_PANEL_ID);
  if (removePanel && root) root.remove();
}

function vtResetPanel() {
  vtForgetTask(true);
}

function vtVideoEl() {
  return document.querySelector('video.html5-main-video') || document.querySelector('video');
}

function vtFormatTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function vtSeek(seconds) {
  const video = vtVideoEl();
  if (!video) return;
  video.currentTime = Math.max(0, Number(seconds) || 0);
  const play = video.play();
  if (play && typeof play.catch === 'function') play.catch(() => {});
}

/* ---------- 极简 Markdown 渲染:标题 / 表格 / 列表 / 粗体 / [mm:ss] 可点 ---------- */

function vtInline(target, text) {
  const parts = String(text).split(/(\*\*[^*]+\*\*|\[\d{1,2}:\d{2}(?::\d{2})?\])/g);
  parts.forEach((part) => {
    if (!part) return;
    const stamp = part.match(/^\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]$/);
    if (stamp) {
      const secs = stamp[3] === undefined
        ? Number(stamp[1]) * 60 + Number(stamp[2])
        : Number(stamp[1]) * 3600 + Number(stamp[2]) * 60 + Number(stamp[3]);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'vt-ts';
      btn.textContent = part.slice(1, -1);
      btn.addEventListener('click', () => vtSeek(secs));
      target.append(btn);
      return;
    }
    if (/^\*\*[^*]+\*\*$/.test(part)) {
      const strong = document.createElement('strong');
      strong.textContent = part.slice(2, -2);
      target.append(strong);
      return;
    }
    target.append(document.createTextNode(part));
  });
}

function vtRenderMarkdown(root, markdown) {
  root.replaceChildren();
  const lines = String(markdown || '').split('\n');
  let list = null;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const isTable = /^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[index + 1] || '');
    if (isTable) {
      list = null;
      const table = document.createElement('table');
      const head = document.createElement('thead');
      const headRow = document.createElement('tr');
      line.split('|').slice(1, -1).forEach((cell) => {
        const th = document.createElement('th');
        vtInline(th, cell.trim());
        headRow.append(th);
      });
      head.append(headRow);
      table.append(head);
      const body = document.createElement('tbody');
      index += 2;
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) {
        const row = document.createElement('tr');
        lines[index].split('|').slice(1, -1).forEach((cell) => {
          const td = document.createElement('td');
          vtInline(td, cell.trim());
          row.append(td);
        });
        body.append(row);
        index += 1;
      }
      table.append(body);
      root.append(table);
      continue;
    }
    if (heading) {
      list = null;
      const level = Math.min(4, heading[1].length);
      const node = document.createElement(`h${level}`);
      vtInline(node, heading[2]);
      root.append(node);
    } else if (bullet) {
      if (!list) { list = document.createElement('ul'); root.append(list); }
      const li = document.createElement('li');
      vtInline(li, bullet[1]);
      list.append(li);
    } else if (line.trim()) {
      list = null;
      const p = document.createElement('p');
      vtInline(p, line);
      root.append(p);
    }
    index += 1;
  }
}

/* ---------- 面板骨架 ---------- */

function vtBuildPanel() {
  const existing = document.getElementById(VT_PANEL_ID);
  if (existing) return existing;
  const root = document.createElement('div');
  root.id = VT_PANEL_ID;
  if (/(^|\.)douyin\.com$/i.test(location.hostname)) root.classList.add('vt-douyin');
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Video Transcriber 转录面板');
  root.innerHTML = `
    <div class="vt-head">
      <span class="vt-brand">转录工作台</span>
      <span class="vt-head-actions">
        <button type="button" class="vt-icon" data-vt="open" aria-label="在工作台打开">↗</button>
        <button type="button" class="vt-icon" data-vt="close" aria-label="收起面板">×</button>
      </span>
    </div>
    <div class="vt-tabs" role="tablist" aria-label="转录内容">
      <button id="vt-tab-transcript" type="button" role="tab" class="vt-tab active" data-vt-tab="transcript" aria-selected="true" aria-controls="vt-pane-transcript">字幕 <span class="vt-count"></span></button>
      <button id="vt-tab-notes" type="button" role="tab" class="vt-tab" data-vt-tab="notes" aria-selected="false" aria-controls="vt-pane-notes" tabindex="-1">笔记</button>
      <button id="vt-tab-chapters" type="button" role="tab" class="vt-tab" data-vt-tab="chapters" aria-selected="false" aria-controls="vt-pane-chapters" tabindex="-1">章节</button>
    </div>
    <div class="vt-status" role="status" aria-live="polite" aria-atomic="true" hidden><div class="vt-bar" role="progressbar" aria-label="处理进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div><span class="vt-stage"></span></div>
    <div class="vt-body">
      <div id="vt-pane-transcript" class="vt-pane" role="tabpanel" aria-labelledby="vt-tab-transcript" data-vt-pane="transcript"></div>
      <div id="vt-pane-notes" class="vt-pane" role="tabpanel" aria-labelledby="vt-tab-notes" data-vt-pane="notes" hidden></div>
      <div id="vt-pane-chapters" class="vt-pane" role="tabpanel" aria-labelledby="vt-tab-chapters" data-vt-pane="chapters" hidden></div>
    </div>
    <div class="vt-foot"><label><input type="checkbox" class="vt-follow" checked> 跟随播放</label><span class="vt-foot-msg" role="status" aria-live="polite"></span></div>`;
  const tabs = [...root.querySelectorAll('[data-vt-tab]')];
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => vtSwitchTab(tab.dataset.vtTab));
    tab.addEventListener('keydown', (event) => {
      let next = null;
      if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
      if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
      if (event.key === 'Home') next = tabs[0];
      if (event.key === 'End') next = tabs[tabs.length - 1];
      if (next) { event.preventDefault(); vtSwitchTab(next.dataset.vtTab); next.focus(); }
    });
  });
  root.querySelector('[data-vt="close"]').addEventListener('click', () => vtResetPanel());
  root.querySelector('[data-vt="open"]').addEventListener('click', () => {
    if (vtState.detailUrl) window.open(vtState.detailUrl, 'vt-workbench');
  });
  const follow = root.querySelector('.vt-follow');
  follow.checked = vtState.followPlayback;
  follow.addEventListener('change', (event) => {
    vtState.followPlayback = event.target.checked;
  });
  const host = document.querySelector('#secondary-inner') || document.querySelector('#secondary');
  if (host) host.prepend(root); else (document.body || document.documentElement).append(root);
  return root;
}

function vtSwitchTab(name) {
  vtState.tab = name;
  const root = document.getElementById(VT_PANEL_ID);
  if (!root) return;
  root.querySelectorAll('[data-vt-tab]').forEach((tab) => {
    const active = tab.dataset.vtTab === name;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  root.querySelectorAll('[data-vt-pane]').forEach((pane) => {
    pane.hidden = pane.dataset.vtPane !== name;
  });
}

function vtSetStatus(text, percent, isError = false) {
  const root = document.getElementById(VT_PANEL_ID);
  if (!root) return;
  const box = root.querySelector('.vt-status');
  if (!text) { box.hidden = true; root.setAttribute('aria-busy', 'false'); return; }
  box.hidden = false;
  box.setAttribute('role', isError ? 'alert' : 'status');
  box.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  root.querySelector('.vt-stage').textContent = text;
  const amount = Math.max(0, Math.min(100, Number(percent) || 0));
  const bar = root.querySelector('.vt-bar');
  bar.setAttribute('aria-valuenow', String(amount));
  bar.querySelector('i').style.width = `${Math.max(2, amount)}%`;
  root.setAttribute('aria-busy', String(!isError && amount < 100));
}

function vtFoot(message) {
  const root = document.getElementById(VT_PANEL_ID);
  if (root) root.querySelector('.vt-foot-msg').textContent = message || '';
}

function vtResolveDetailUrl(detailUrl, workbenchBase) {
  if (!detailUrl || !workbenchBase) return '';
  try {
    const base = new URL(workbenchBase);
    const resolved = new URL(detailUrl, base);
    return resolved.origin === base.origin && ['http:', 'https:'].includes(resolved.protocol) ? resolved.href : '';
  } catch (_) {
    return '';
  }
}

function vtSameChapters(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/* ---------- 内容渲染 ---------- */

function vtRenderTranscript() {
  const root = document.getElementById(VT_PANEL_ID);
  if (!root) return;
  const pane = root.querySelector('[data-vt-pane="transcript"]');
  pane.replaceChildren();
  root.querySelector('.vt-count').textContent = vtState.segments.length ? String(vtState.segments.length) : '';
  vtState.segments.forEach((segment, index) => {
    const row = document.createElement('div');
    row.className = 'vt-line';
    row.dataset.index = String(index);
    const time = document.createElement('button');
    time.type = 'button';
    time.className = 'vt-time';
    time.textContent = vtFormatTime(segment.start);
    const text = document.createElement('div');
    text.className = 'vt-text';
    text.textContent = segment.text;
    row.append(time, text);
    row.addEventListener('click', () => vtSeek(segment.start));
    pane.append(row);
  });
}

function vtRenderNotes() {
  const root = document.getElementById(VT_PANEL_ID);
  if (!root) return;
  const pane = root.querySelector('[data-vt-pane="notes"]');
  if (!vtState.notes) {
    pane.replaceChildren(Object.assign(document.createElement('p'), {
      className: 'vt-empty',
      textContent: '笔记正在生成…完成后会自动出现在这里。',
    }));
    return;
  }
  vtRenderMarkdown(pane, vtState.notes);
}

function vtRenderChapters() {
  const root = document.getElementById(VT_PANEL_ID);
  if (!root) return;
  const pane = root.querySelector('[data-vt-pane="chapters"]');
  pane.replaceChildren();
  if (!vtState.chapters.length) {
    pane.append(Object.assign(document.createElement('p'), { className: 'vt-empty', textContent: '章节正在生成…' }));
    return;
  }
  vtState.chapters.forEach((chapter) => {
    const card = document.createElement('div');
    card.className = 'vt-chapter';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vt-ts';
    btn.textContent = vtFormatTime(chapter.start);
    btn.addEventListener('click', () => vtSeek(chapter.start));
    const title = document.createElement('span');
    title.className = 'vt-chapter-title';
    title.textContent = chapter.title || '未命名章节';
    card.append(btn, title);
    if (chapter.summary) {
      const p = document.createElement('p');
      p.textContent = chapter.summary;
      card.append(p);
    }
    pane.append(card);
  });
}

/* ---------- 播放联动:当前句高亮 + 自动滚动 ---------- */

function vtBindPlayback() {
  const video = vtVideoEl();
  if (!video || video.dataset.vtBound === '1') return;
  video.dataset.vtBound = '1';
  let last = 0;
  video.addEventListener('timeupdate', () => {
    if (!vtState.segments.length) return;
    const now = Date.now();
    if (now - last < 400) return;                   // 节流,别每帧都算
    last = now;
    const t = video.currentTime;
    let index = -1;
    for (let i = 0; i < vtState.segments.length; i += 1) {
      if (vtState.segments[i].start <= t) index = i; else break;
    }
    if (index === vtState.activeIndex) return;
    vtState.activeIndex = index;
    const root = document.getElementById(VT_PANEL_ID);
    if (!root) return;
    root.querySelectorAll('.vt-line.active').forEach((el) => el.classList.remove('active'));
    const target = root.querySelector(`.vt-line[data-index="${index}"]`);
    if (target) {
      target.classList.add('active');
      if (vtState.followPlayback && vtState.tab === 'transcript') {
        target.scrollIntoView({ block: 'nearest' });
      }
    }
  });
}

/* ---------- 轮询工作台,把笔记/章节接回面板 ---------- */

async function vtPoll() {
  const taskId = vtState.taskId;
  if (!taskId) return;
  const pollGeneration = vtState.pollGeneration;
  const request = ++vtState.pollRequest;
  let payload = null;
  try {
    payload = await chrome.runtime.sendMessage({ type: 'VT_PANEL_STATUS', taskId });
  } catch (_) { return; }
  // 导航、重新导入、换账号、完成/停止，以及同一任务的并发请求乱序，都不能覆盖当前面板。
  if (pollGeneration !== vtState.pollGeneration || taskId !== vtState.taskId || request < vtState.pollApplied) return;
  vtState.pollApplied = request;
  if (!payload || !payload.ok) {
    if (payload && ['TOKEN_INVALID', 'TOKEN_MISSING', 'TASK_NOT_FOUND', 'CREDENTIAL_CHANGED'].includes(payload.code)) {
      vtForgetTask(true);
      return;
    }
    vtFoot(payload && payload.message ? payload.message : '读取加工进度失败');
    return;
  }
  const data = payload.data || {};
  const detailUrl = vtResolveDetailUrl(data.detail_url, payload.workbenchBase);
  if (detailUrl !== vtState.detailUrl) vtState.detailUrl = detailUrl;
  const notes = typeof data.summary_md === 'string' ? data.summary_md : '';
  if (notes !== vtState.notes) {
    vtState.notes = notes;
    vtRenderNotes();
  }
  const chapters = Array.isArray(data.chapters) ? data.chapters : [];
  if (!vtSameChapters(chapters, vtState.chapters)) {
    vtState.chapters = chapters;
    vtRenderChapters();
  }
  const segments = Array.isArray(data.segments) ? data.segments : [];
  if (segments.length && JSON.stringify(segments) !== JSON.stringify(vtState.segments)) {
    vtState.segments = segments;
    vtRenderTranscript();
    vtBindPlayback();
  }
  if (data.status === 'success') {
    vtSetStatus('', 0);
    vtFoot('加工完成');
    vtStopPolling();
  } else if (data.status === 'failed') {
    vtSetStatus(`处理失败：${data.error || '未知原因'}`, 100);
    vtStopPolling();
  } else {
    vtSetStatus(data.stage || '正在加工…', data.progress);
  }
}

function vtStartPolling() {
  vtStopPolling();
  vtState.pollTimer = setInterval(vtPoll, 3000);
  vtPoll();
}

/* ---------- 对外入口:字幕就地显示,加工进度就地追踪 ---------- */

function vtShowSegments(segments, taskId) {
  vtStopPolling();
  vtState = {
    ...vtState,
    segments: segments || [],
    taskId: taskId || '',
    detailUrl: '',
    notes: '',
    chapters: [],
    activeIndex: -1,
  };
  vtBuildPanel();
  vtSwitchTab(vtState.tab || 'transcript');
  vtSetStatus('', 0);
  vtFoot('');
  vtRenderTranscript();
  vtRenderNotes();
  vtRenderChapters();
  vtBindPlayback();
  if (taskId) { vtSetStatus('已送入工作台，正在加工…', 5); vtStartPolling(); }
}

function vtShowMessage(message, isError) {
  // Rebuild the shell as well as clearing memory: otherwise a second import on the same
  // YouTube page can keep the previous video's rendered notes visible while extraction runs.
  vtForgetTask(true);
  vtBuildPanel();
  vtSetStatus(message, isError ? 100 : 5, isError);
  vtFoot(isError ? '' : '请稍候');
}

// Popup repair probes this explicit marker before injecting an older open tab again.
globalThis.__VT_PANEL_READY__ = true;

if (globalThis.__VT_TEST__) {
  globalThis.__VT_TEST__.panel = {
    poll: vtPoll,
    state: () => vtState,
    setState: (next) => { vtState = { ...vtState, ...next }; },
    stop: vtStopPolling,
  };
}
