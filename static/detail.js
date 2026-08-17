(() => {
  'use strict';
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const state = {
    task: null, taskId: decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || ''), userId: null,
    titleEdit: null,
    activeSegment: -1, showTranslation: false, transcriptQuery: '',
    subtitlesRendered: false, mindmapRendered: false,
    chatThreads: [], chatThreadId: null, chatContext: null, chatLoaded: false, chatBusy: false,
    chatListRequest: 0, chatThreadRequest: 0,
    summaryJob: null, summaryPollTimer: 0, summaryPollRequest: 0,
    xiaoePlayback: null, xiaoePlaybackGeneration: 0, xiaoeHls: null,
    xiaoeRefreshing: false, xiaoeRefreshTimer: 0,
    mindmap: {
      nodes: [], byId: new Map(), selected: null, collapsed: new Set(), source: 'notes',
      scale: 1, x: 0, y: 0, width: 0, height: 0, view: 'full', fitted: false,
      layouts: new Map(), elements: new Map(), positions: new Map(), overrides: new Map(),
      editing: null, editSession: null, miniViewport: null, miniVisible: true, fullscreen: false, layoutMeasured: false,
    },
  };
  // 搜索状态:hits 是按文档顺序排好的 <mark> 列表,index 是「当前第几处」。
  // composing 用来挡住中文输入法拼音阶段的 input 事件(否则打「规划」时 guihua 就先搜一次,列表会闪)。
  const search = { query: '', hits: [], index: -1, composing: false, timer: 0, filter: false };
  const LANGS = [
    { code: 'zh', label: '简体中文' }, { code: 'zh-Hant', label: '繁體中文' },
    { code: 'en', label: 'English' }, { code: 'ja', label: '日本語' }, { code: 'ko', label: '한국어' },
  ];
  const LANG_KEY = 'vt-translate-lang';
  const FOCUS_KEY = 'vt-detail-focus';
  const PLAYER_COLLAPSED_KEY = 'vt-player-collapsed';
  const PANE_SIZE_KEY = 'vt-detail-left-pane';
  const LEGACY_PREFERENCE_KEYS = [LANG_KEY, FOCUS_KEY, PLAYER_COLLAPSED_KEY, PANE_SIZE_KEY];
  const mobilePaneScroll = { transcript: 0, ai: 0 };
  let mobilePane = 'transcript';

  const XIAOE_PLAYBACK_SOURCE = 'vt-xiaoe-workbench-v1';
  const XIAOE_SILENT_KEY = 'vt-xiaoe-silent-refresh';
  window.addEventListener('message',event=>{
    if(event.source!==window||event.origin!==location.origin)return;const data=event.data;
    if(!data||data.source!==XIAOE_PLAYBACK_SOURCE||data.taskId!==state.taskId)return;
    if(data.type==='VT_XIAOE_PLAYBACK'){
      const videoUrl=trustedXiaoePlaybackUrl(data.videoUrl);if(!videoUrl)return;
      state.xiaoeRefreshing=false;
      const expiresAt=Number(data.expiresAt||0)||0;
      const same=state.xiaoePlayback&&state.xiaoePlayback.videoUrl===videoUrl;
      state.xiaoePlayback={videoUrl,expiresAt};
      if(!same){state.xiaoePlaybackGeneration+=1;if(state.task&&state.task.source_type==='xiaoe')configurePlayer(state.task);}
      renderXiaoeBar();
      return;
    }
    if(data.type==='VT_XIAOE_REFRESH_STARTED'){
      const result=data.result||{};
      if(!result.ok){state.xiaoeRefreshing=false;renderXiaoeBar();toast(result.message||'无法开始恢复画面。','error');}
      return;
    }
    if(data.type==='VT_XIAOE_REFRESH_FAILED'){
      state.xiaoeRefreshing=false;renderXiaoeBar();
      toast((data.result&&data.result.message)||'画面恢复失败。','error');
    }
  });

  function xiaoeSilentPreferred(){try{return localStorage.getItem(XIAOE_SILENT_KEY)==='1';}catch(_){return false;}}
  function xiaoeExpiryLabel(at){
    const when=new Date(at);const pad=n=>String(n).padStart(2,'0');
    return `${pad(when.getMonth()+1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
  }
  // 状态行只讲三件事:画面还能用多久、失效时怎么恢复、恢复时用不用打开页面。
  function renderXiaoeBar(){
    const bar=$('#xiaoe-playback-bar');if(!bar)return;
    const task=state.task;
    if(!task||task.source_type!=='xiaoe'){bar.hidden=true;return;}
    bar.hidden=false;
    const status=$('#xiaoe-playback-status'),button=$('#xiaoe-refresh'),toggle=$('#xiaoe-silent-refresh');
    const live=state.xiaoePlayback&&trustedXiaoePlaybackUrl(state.xiaoePlayback.videoUrl);
    const expiresAt=Number(state.xiaoePlayback&&state.xiaoePlayback.expiresAt||0);
    if(toggle)toggle.checked=xiaoeSilentPreferred();
    if(state.xiaoeRefreshing){
      bar.dataset.state='refreshing';
      status.textContent=xiaoeSilentPreferred()?'正在后台读取新的画面地址…':'已打开课程页读取新的画面地址…';
      button.classList.add('is-busy');button.disabled=true;button.textContent='恢复中…';
      return;
    }
    button.classList.remove('is-busy');button.disabled=false;
    if(live){
      bar.dataset.state='live';
      status.textContent=expiresAt?`视频画面有效期至 ${xiaoeExpiryLabel(expiresAt)}，过期后可一键恢复。`:'视频画面来自浏览器会话，过期后可一键恢复。';
      button.textContent='刷新画面';
    }else{
      bar.dataset.state='expired';
      status.textContent='视频画面已过期，当前只播放已保存的音频。转录、AI 笔记和章节不受影响。';
      button.textContent='恢复视频画面';
    }
  }
  function requestXiaoeRefresh(){
    const task=state.task;if(!task||task.source_type!=='xiaoe'||state.xiaoeRefreshing)return;
    state.xiaoeRefreshing=true;renderXiaoeBar();
    window.postMessage({
      source:XIAOE_PLAYBACK_SOURCE,type:'VT_XIAOE_REFRESH_REQUEST',taskId:state.taskId,
      sourceUrl:task.source||'',mode:xiaoeSilentPreferred()?'background':'foreground',
    },location.origin);
    // 扩展没装或没重载时不会有任何回音,给一个明确的收尾。
    clearTimeout(state.xiaoeRefreshTimer);
    state.xiaoeRefreshTimer=setTimeout(()=>{
      if(!state.xiaoeRefreshing)return;
      state.xiaoeRefreshing=false;renderXiaoeBar();
      toast('扩展没有响应。请在 chrome://extensions 重新加载扩展后重试。','error');
    },70_000);
  }

  function preferenceKey(base) {
    // The authenticated user is the normal scope.  The task id is a safe fallback while /api/me
    // is unavailable: task ids are owner-private, so one browser account cannot inherit another's.
    const scope = state.userId ? `user:${state.userId}` : `task:${state.taskId || 'unknown'}`;
    return `${base}:${scope}`;
  }
  function readPreference(base, fallback = null) {
    try { const value = localStorage.getItem(preferenceKey(base)); return value == null ? fallback : value; }
    catch (_) { return fallback; }
  }
  function writePreference(base, value) {
    try { localStorage.setItem(preferenceKey(base), String(value)); } catch (_) { /* 隐私模式下忽略 */ }
  }
  function discardLegacyPreferences() {
    // 0.15.4 and earlier used browser-global keys.  Never import them into an unknown account.
    try { LEGACY_PREFERENCE_KEYS.forEach(key => localStorage.removeItem(key)); } catch (_) { /* 忽略 */ }
  }

  function toast(message, type = 'info') {
    const item = document.createElement('div'); item.className = `toast ${type}`; item.setAttribute('role', type === 'error' ? 'alert' : 'status');
    const text = document.createElement('span'); text.textContent = message;
    const close = document.createElement('button'); close.type = 'button'; close.ariaLabel = '关闭通知'; close.textContent = '×'; close.onclick = () => item.remove();
    item.append(text, close); $('#toast-region').append(item); setTimeout(() => item.remove(), 4500);
  }
  async function api(path, options = {}) {
    const response = await fetch(path, options); const type = response.headers.get('content-type') || '';
    if (response.status === 401) { if (!options.silent401) location.href = `/login?next=${encodeURIComponent(location.pathname)}`; throw new Error('需要登录'); }
    const body = type.includes('json') ? await response.json() : await response.text();
    if (!response.ok) throw new Error((body && body.detail) || body || `请求失败 (${response.status})`); return body;
  }
  function formatTime(value, millis = false) {
    const total = Math.max(0, Number(value) || 0), hours = Math.floor(total / 3600), minutes = Math.floor(total % 3600 / 60), seconds = Math.floor(total % 60);
    const base = hours ? `${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(seconds).padStart(2,'0')}` : `${String(minutes).padStart(2,'0')}:${String(seconds).padStart(2,'0')}`;
    return millis ? `${base}.${String(Math.floor(total % 1 * 1000)).padStart(3,'0')}` : base;
  }
  function textNode(tag, text, className) { const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; return node; }
  async function copyText(text, label = '内容') { try { await navigator.clipboard.writeText(text); toast(`${label}已复制`, 'success'); } catch { toast('浏览器拒绝剪贴板访问，请手动复制', 'error'); } }

  /* ---------- 容器内平滑滚动(0.12.6) ----------
     左栏 .left-pane 带 container-type:inline-size(响应式指挥条在用),CSS containment 会让
     Chrome 静默吞掉 scrollIntoView({behavior:'smooth'}) 和 scrollTo({behavior:'smooth'}):
     实测发起后 scrollTop 永远停在原地,而同一元素用 behavior:'instant' 立刻就能滚到位。
     后果是「搜索跳下一处」和「播放时转录跟随」两处滚动全部失效。
     这里改成自己用 rAF 直接改 scrollTop,绕开 containment。 */
  const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)');
  const scrollAnim = new WeakMap();
  function scrollerOf(el) {
    let node = el.parentElement;
    while (node) { const oy = getComputedStyle(node).overflowY; if (oy === 'auto' || oy === 'scroll') return node; node = node.parentElement; }
    return null;
  }
  function scrollElementIntoView(el, { block = 'center', smooth = true } = {}) {
    if (!el || !el.isConnected) return;
    const box = scrollerOf(el); if (!box) return;
    const br = box.getBoundingClientRect(), er = el.getBoundingClientRect();
    const delta = block === 'center'
      ? (er.top - br.top) - (box.clientHeight / 2 - er.height / 2)
      : er.top < br.top ? er.top - br.top - 14
      : er.bottom > br.bottom ? er.bottom - br.bottom + 14
      : 0;
    if (!delta) return;
    const to = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop + delta));
    const running = scrollAnim.get(box); if (running) cancelAnimationFrame(running);
    // 页面不可见时浏览器完全不触发 rAF,缓动一帧都不会跑,滚动会永远停在原地 —— 直接跳过去
    if (!smooth || REDUCED_MOTION.matches || document.hidden) { box.scrollTop = to; scrollAnim.delete(box); return; }
    const from = box.scrollTop, dist = to - from, duration = Math.min(480, 190 + Math.abs(dist) * 0.11);
    let start = 0;
    const step = (now) => {
      if (!start) start = now;
      const p = Math.min(1, (now - start) / duration), eased = 1 - Math.pow(1 - p, 3);
      box.scrollTop = from + dist * eased;
      if (p < 1) scrollAnim.set(box, requestAnimationFrame(step)); else scrollAnim.delete(box);
    };
    scrollAnim.set(box, requestAnimationFrame(step));
  }

  function temporalTrace(event) {
    // 时间戳的跳转和当前段落反馈已经足够清楚。保留此稳定调用点，
    // 但不再生成跨工作区发光连线，避免打断长内容阅读。
    void event;
  }

  function activateTab(button, groupSelector, dataName) {
    const tabs = $$(groupSelector); tabs.forEach(tab => { const active = tab === button; tab.setAttribute('aria-selected', String(active)); tab.tabIndex = active ? 0 : -1; const panel = $(`#panel-${tab.dataset[dataName + 'Tab']}`); if (panel) panel.hidden = !active; });
    // 0.12.5:工具条在三个 tab 下都保留。旧版只在「转录」显示,切到字幕/章节时整条消失,
    // 内容区顶部会瞬间上移 42px;而且字幕和章节根本没法搜索。
    if (dataName === 'left') {
      const bar = document.getElementById('transcript-toolbar'); if (bar) bar.hidden = false;
      if (button.dataset.leftTab === 'subtitles') ensureSubtitlesRendered();
      syncSearchPlaceholder(); runSearch({ resetIndex: true, scroll: false });
    }
    if (dataName === 'right') {
      const bar = document.getElementById('notes-toolbar'); if (bar) bar.hidden = button.dataset.rightTab !== 'notes';
      if (button.dataset.rightTab === 'ask' && !state.chatLoaded) loadConversations();
      // 思维导图和 AI 笔记/询问 AI 一样，只占右栏；左侧播放器与转录始终留在场。
      const isAsk = button.dataset.rightTab === 'ask';
      const isMindmap = button.dataset.rightTab === 'mindmap';
      const rightContent = $('.right-content');
      if (rightContent) {
        rightContent.classList.toggle('is-ask-active', isAsk);
        rightContent.classList.toggle('is-mindmap-active', isMindmap);
      }
      if (isMindmap) ensureMindmapRendered();
      // 面板刚从 hidden 变为可测量状态时，按“最终右栏”而非旧的隐藏/全宽尺寸排版。
      // 后续在笔记、问答、导图之间切换不重置用户手动缩放和拖拽的位置。
      if (isMindmap && !state.mindmap.layoutMeasured) {
        setTimeout(() => {
          // 初次载入时导图面板尚 hidden，卡片 offsetWidth 会是 0；必须等右栏可见
          // 后再测一次，否则缩略图会得到一组 width=0 的空白节点。
          paintMindmap({ fit: false });
          state.mindmap.layoutMeasured = true;
          fitMindmap();
        }, 40);
      }
    }
  }
  function activateTabWithTransition(button, groupSelector, dataName) {
    const apply = () => activateTab(button, groupSelector, dataName);
    // Native View Transitions only wraps the DOM tab swap. It does not recreate
    // any panel, so conversation scroll, mind-map zoom and manual node positions
    // survive exactly as they do in the non-animated fallback.
    if (dataName !== 'right' || REDUCED_MOTION.matches || typeof document.startViewTransition !== 'function') { apply(); return; }
    try { document.startViewTransition(apply); } catch (_) { apply(); }
  }
  function installTabs(selector, dataName) {
    $$(selector).forEach(button => { button.addEventListener('click', () => activateTabWithTransition(button, selector, dataName)); button.addEventListener('keydown', event => { if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return; event.preventDefault(); const tabs = $$(selector), current = tabs.indexOf(button); let next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length; tabs[next].focus(); activateTabWithTransition(tabs[next], selector, dataName); }); });
  }
  function originLink(seconds) {
    // 原站深链:B站/YouTube 带 t= 定位;抖音无定位参数,退回原链接。普通超链接,非 iframe。
    const t = state.task; if (!t || !t.source || !['bilibili', 'youtube', 'douyin', 'xiaoe'].includes(t.source_type)) return null;
    if (seconds == null) return t.source;
    const s = Math.max(0, Math.floor(Number(seconds) || 0)), sep = t.source.includes('?') ? '&' : '?';
    if (t.source_type === 'bilibili') return `${t.source}${sep}t=${s}`;
    if (t.source_type === 'youtube') return `${t.source}${sep}t=${s}s`;
    return t.source;
  }
  function bvidOf(source) { const m = /\/video\/(BV[0-9A-Za-z]+)/.exec(source || ''); return m ? m[1] : null; }
  function ytIdOf(source) {
    const m = /[?&]v=([A-Za-z0-9_-]{6,20})/.exec(source || '') || /youtu\.be\/([A-Za-z0-9_-]{6,20})/.exec(source || '');
    return m ? m[1] : null;
  }
  function douyinIdOf(source) {
    const m = /^https:\/\/(?:www\.|m\.)?douyin\.com\/video\/([0-9]{8,32})\/?(?:[?#]|$)/.exec(source || '');
    return m ? m[1] : null;
  }
  const DOUYIN_PLAYER_ORIGIN = 'https://open.douyin.com';
  const DOUYIN_PLAYER_BRIDGE = 'video-transcriber-douyin-player-v1';
  function douyinNonce() {
    const bytes = new Uint8Array(16); crypto.getRandomValues(bytes);
    return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  }
  function douyinEmbed(videoId, nonce) {
    return `${DOUYIN_PLAYER_ORIGIN}/player/video?vid=${encodeURIComponent(videoId)}&autoplay=0&vt_nonce=${encodeURIComponent(nonce)}`;
  }
  // 抖音官方嵌入页在窄 iframe 中仍渲染 1280px 桌面画布，直接 width:100% 会只露出
  // 左上角。外层舞台按实测完整画布等比缩放，iframe 本身仍是官方页面和官方视频流。
  const DOUYIN_EMBED_WIDTH = 1280;
  const DOUYIN_EMBED_HEIGHT = 755;
  const douyin = {
    stage: null, frame: null, videoId: null, nonce: null, ready: false,
    observer: null, resizeHandler: null, messageHandler: null, requestSeq: 0, pending: new Map(),
  };
  function douyinDestroy(shell = $('.player-shell')) {
    if (douyin.observer) douyin.observer.disconnect();
    if (douyin.resizeHandler) window.removeEventListener('resize', douyin.resizeHandler);
    if (douyin.messageHandler) window.removeEventListener('message', douyin.messageHandler);
    douyin.pending.forEach(({ timer, resolve }) => { clearTimeout(timer); resolve(false); });
    douyin.pending.clear();
    if (douyin.stage && douyin.stage.isConnected) douyin.stage.remove();
    douyin.stage = null; douyin.frame = null; douyin.videoId = null; douyin.nonce = null; douyin.ready = false;
    douyin.observer = null; douyin.resizeHandler = null; douyin.messageHandler = null;
    if (shell) shell.classList.remove('douyin-mode');
  }
  function douyinMount(shell, frame, videoId, nonce) {
    douyinDestroy(shell);
    const stage = document.createElement('div');
    stage.className = 'douyin-stage'; stage.setAttribute('aria-label', '抖音官方播放器');
    stage.append(frame); shell.classList.add('douyin-mode'); shell.append(stage);
    douyin.stage = stage; douyin.frame = frame; douyin.videoId = videoId; douyin.nonce = nonce;
    douyin.messageHandler = (event) => {
      if (event.source !== frame.contentWindow || event.origin !== DOUYIN_PLAYER_ORIGIN) return;
      const message = event.data;
      if (!message || message.source !== DOUYIN_PLAYER_BRIDGE || message.nonce !== nonce || message.videoId !== videoId) return;
      if (message.type === 'ready') { douyin.ready = true; return; }
      if (message.type !== 'seek-result' || typeof message.requestId !== 'string') return;
      const pending = douyin.pending.get(message.requestId); if (!pending) return;
      clearTimeout(pending.timer); douyin.pending.delete(message.requestId); pending.resolve(message.ok === true);
    };
    window.addEventListener('message', douyin.messageHandler);
    const sync = () => {
      if (!stage.isConnected || !stage.clientWidth) return;
      stage.style.setProperty('--douyin-scale', String(stage.clientWidth / DOUYIN_EMBED_WIDTH));
    };
    sync(); requestAnimationFrame(sync);
    if (typeof ResizeObserver === 'function') {
      douyin.observer = new ResizeObserver(sync); douyin.observer.observe(stage);
    } else {
      douyin.resizeHandler = sync; window.addEventListener('resize', sync, { passive: true });
    }
    return stage;
  }
  function douyinPost(type, extra = {}) {
    if (!douyin.frame || !douyin.frame.isConnected || !douyin.frame.contentWindow || !douyin.nonce || !douyin.videoId) return false;
    douyin.frame.contentWindow.postMessage({
      source: DOUYIN_PLAYER_BRIDGE, type, nonce: douyin.nonce, videoId: douyin.videoId, ...extra,
    }, DOUYIN_PLAYER_ORIGIN);
    return true;
  }
  function douyinRequestSeek(seconds) {
    const requestId = `seek-${++douyin.requestSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { douyin.pending.delete(requestId); resolve(false); }, 1800);
      douyin.pending.set(requestId, { timer, resolve });
      if (!douyinPost('seek', { requestId, seconds: Math.max(0, Number(seconds) || 0) })) {
        clearTimeout(timer); douyin.pending.delete(requestId); resolve(false);
      }
    });
  }
  function seekActionLabel(seconds) {
    const time = formatTime(seconds);
    return state.task && state.task.source_type === 'douyin'
      ? `跳转当前抖音播放器到 ${time}`
      : `跳转到 ${time}`;
  }
  // YouTube 官方 IFrame API(0.11.2):与 B站不同,YouTube 开放播放器控制,所以能做到
  // 「页内画面 + 精确 seek + 逐句高亮跟随」——B站因 postMessage 不通只能带 t= 重载。
  const yt = { player: null, ready: false, timer: null, videoId: null };
  const bili = { frame: null, control: null, bvid: null, seconds: 0, startedAt: 0, playing: false };
  function ytLoadApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (yt.apiPromise) return yt.apiPromise;
    yt.apiPromise = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (typeof prev === 'function') prev(); resolve(); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => resolve();               // 加载失败就走降级(封面卡)
      document.head.append(s);
      setTimeout(resolve, 8000);                 // 网络受限时不无限等
    });
    return yt.apiPromise;
  }
  function ytDestroy() {
    if (yt.timer) { clearInterval(yt.timer); yt.timer = null; }
    if (yt.player && typeof yt.player.destroy === 'function') { try { yt.player.destroy(); } catch (_) { /* 已卸载 */ } }
    yt.player = null; yt.ready = false; yt.videoId = null;
  }
  async function ytMount(shell, videoId) {
    await ytLoadApi();
    if (!(window.YT && window.YT.Player)) return false;   // API 没到:交回封面卡
    const host = document.createElement('div');
    host.className = 'yt-frame';
    shell.append(host);
    yt.videoId = videoId;
    yt.player = new window.YT.Player(host, {
      videoId,
      playerVars: { rel: 0, modestbranding: 1, playsinline: 1 },
      events: {
        onReady: () => {
          yt.ready = true;
          // 轮询当前播放时间做逐句高亮(IFrame API 没有 timeupdate 事件)
          yt.timer = setInterval(() => {
            if (!yt.player || typeof yt.player.getCurrentTime !== 'function') return;
            const t = Number(yt.player.getCurrentTime()) || 0;
            let active = -1;
            ((state.task && state.task.segments) || []).forEach((segment, index) => {
              if (Number(segment.start) <= t) active = index;
            });
            if (active !== state.activeSegment) { state.activeSegment = active; highlightSegment(); }
          }, 500);
        },
      },
    });
    return true;
  }
  function biliEmbed(bvid, seconds, autoplay) {
    const t = Math.max(0, Math.floor(Number(seconds) || 0));
    return `https://player.bilibili.com/player.html?bvid=${bvid}&page=1&danmaku=0&autoplay=${autoplay ? 1 : 0}&high_quality=1${t ? `&t=${t}` : ''}`;
  }
  function biliCurrentTime() {
    const elapsed = bili.playing && bili.startedAt ? (performance.now() - bili.startedAt) / 1000 : 0;
    return Math.max(0, bili.seconds + elapsed);
  }
  function syncBiliSurfaceControl() {
    if (!bili.control) return;
    bili.control.setAttribute('aria-pressed', String(bili.playing));
    bili.control.ariaLabel = bili.playing ? '暂停 B站 视频' : '播放 B站 视频';
    bili.control.title = bili.playing ? '点击画面暂停' : '点击画面播放';
    const icon = $('.bili-surface-icon', bili.control); if (icon) icon.textContent = bili.playing ? 'Ⅱ' : '▶';
  }
  function biliSetPlayback(seconds, playing) {
    if (!bili.frame || !bili.bvid) return;
    bili.seconds = Math.max(0, Number(seconds) || 0);
    bili.startedAt = performance.now();
    bili.playing = Boolean(playing);
    bili.frame.src = biliEmbed(bili.bvid, bili.seconds, bili.playing);
    syncBiliSurfaceControl();
  }
  function biliTogglePlayback() { biliSetPlayback(biliCurrentTime(), !bili.playing); }
  function biliDestroy(shell = $('.player-shell')) {
    const control = shell && shell.querySelector('.bili-surface-toggle'); if (control) control.remove();
    const frame = shell && shell.querySelector('.bili-frame'); if (frame) frame.remove();
    bili.frame = null; bili.control = null; bili.bvid = null; bili.seconds = 0; bili.startedAt = 0; bili.playing = false;
  }
  function biliMount(shell, bvid) {
    const frame = document.createElement('iframe');
    frame.className = 'bili-frame'; frame.src = biliEmbed(bvid, 0, false);
    frame.title = 'B站播放器'; frame.allowFullscreen = true; frame.setAttribute('allow', 'autoplay; fullscreen');
    const control = document.createElement('button');
    control.type = 'button'; control.className = 'bili-surface-toggle';
    const icon = document.createElement('span'); icon.className = 'bili-surface-icon'; icon.setAttribute('aria-hidden', 'true'); control.append(icon);
    control.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); biliTogglePlayback(); });
    shell.append(frame, control);
    bili.frame = frame; bili.control = control; bili.bvid = bvid; syncBiliSurfaceControl();
  }
  function seek(seconds, index = -1) {
    const player = $('#player');
    if (!player.getAttribute('src')) {
      // YouTube 零存储任务:官方 IFrame API 可精确 seek,页内直接跳,不必再开原站标签页
      if (yt.ready && yt.player && typeof yt.player.seekTo === 'function') {
        yt.player.seekTo(Math.max(0, Number(seconds) || 0), true);
        if (typeof yt.player.playVideo === 'function') yt.player.playVideo();
        state.activeSegment = index; highlightSegment(); return;
      }
      // B站零存储任务:页内 iframe 用原站播放器,点时间戳=带 t= 重载定位(约 1 秒缓冲)
      const bvid = state.task && state.task.source_type === 'bilibili' ? bvidOf(state.task.source) : null;
      if (bili.frame && bvid) { biliSetPlayback(seconds, true); state.activeSegment = index; highlightSegment(); return; }
      // 抖音官方嵌入页没有公开 IFrame API。扩展只在这个官方 iframe 内建立一条最小控制桥，
      // 用随机 nonce、父窗口来源和视频 ID 三重校验后调用官方播放器实例 seek；不读取媒体地址或 Cookie。
      if (state.task && state.task.source_type === 'douyin' && douyin.frame) {
        const restored = revealVideoForTimestampJump();
        const jump = async () => {
          setMobilePane('transcript', { top: true });
          const ok = await douyinRequestSeek(seconds);
          if (!ok) { toast('页内跳转桥未就绪。请在 chrome://extensions 重载扩展，再刷新此详情页。', 'error'); return; }
          state.activeSegment = index; highlightSegment();
        };
        if (restored) requestAnimationFrame(() => requestAnimationFrame(jump)); else jump();
        return;
      }
      // 其余无本地媒体的平台任务:深链跳原站定位;复用同名标签页避免开一堆新页
      const url = originLink(seconds);
      if (url) { const w = window.open(url, 'vt-origin'); if (w) w.focus(); state.activeSegment = index; highlightSegment(); return; }
      toast('此任务没有可播放媒体，无法跳转', 'error'); return;
    }
    player.currentTime = Math.max(0, Number(seconds) || 0); state.activeSegment = index; highlightSegment(); player.play().catch(() => {});
  }
  function highlightSegment(playheadSeconds = null, { scroll = true } = {}) {
    let activeEl = null, activePara = null;
    $$('#segments .sent').forEach((el) => {
      const on = Number(el.dataset.index) === state.activeSegment;
      el.classList.toggle('active', on);
      if (on) activeEl = el;
    });
    $$('#segments .para').forEach((para) => {
      const on = Boolean(para.querySelector('.sent.active'));
      para.classList.toggle('active', on);
      para.toggleAttribute('data-current', on);
      const timestamp = $('.timestamp', para);
      if (timestamp) {
        if (on) timestamp.setAttribute('aria-current', 'true');
        else timestamp.removeAttribute('aria-current');
      }
      if (!on) para.style.removeProperty('--playback-progress');
      if (on) activePara = para;
    });
    if (activeEl && Number.isFinite(Number(playheadSeconds))) {
      const index = Number(activeEl.dataset.index), segment = state.task?.segments?.[index];
      const start = Number(segment?.start) || 0, end = Math.max(start + .2, Number(segment?.end) || start + 1);
      const progress = Math.max(0, Math.min(1, (Number(playheadSeconds) - start) / (end - start)));
      activePara?.style.setProperty('--playback-progress', String(progress));
    }
    if (activeEl && scroll) scrollElementIntoView(activeEl, { block: 'nearest' });
  }
  function seekFromHash() {
    // 从搜索结果深链进来:/tasks/{id}#t=NN → 元数据就绪后跳到该秒并高亮当前段
    const match = /[#&]t=(\d+(?:\.\d+)?)/.exec(location.hash); if (!match) return;
    const seconds = Number(match[1]); const player = $('#player'); if (!player.getAttribute('src')) return;
    const go = () => seek(seconds);
    if (player.readyState >= 1) go(); else player.addEventListener('loadedmetadata', go, { once: true });
  }
  // ---- 阅读分段 v3:类 Knuth–Plass 全局最优断段(与后端 group_segments_for_reading 逻辑镜像) ----
  const PARA = { targetSec: 45, targetW: 320, hardSec: 95, hardW: 650, blockGap: 6 };
  const END_STRONG = '？?！!…', END_MED = '。.', END_WEAK = '，,、;；';
  const TRANSITIONS = ['所以','但是','不过','接下来','接着','首先','其次','再来','最后','总结一下','另外','回到','我们再','我们来','第二','第三','换句话说','举个例子','比如说','OK','Okay','So ','Now ','But ','Next ','First','Finally',"Let's"];
  function readingWeight(text) {
    const cjk = (String(text).match(/[一-鿿]/g) || []).length;
    const words = (String(text).match(/[A-Za-z0-9]+/g) || []).length;
    return cjk + 2 * words;
  }
  function boundaryReward(tail, gap, nextText) {
    let punct = 0;
    if (tail && END_STRONG.includes(tail)) punct = 5;
    else if (tail && END_MED.includes(tail)) punct = 2.5;
    else if (tail && END_WEAK.includes(tail)) punct = 0.8;
    let reward = punct + 1.5 * Math.min(Math.max(gap, 0), 4);
    const next = String(nextText || '').replace(/^[\s"“”「」『』]+/, '');
    if (next && TRANSITIONS.some((m) => next.startsWith(m))) reward += 2;
    return reward;
  }
  function segmentBlock(block) {
    const n = block.length;
    const starts = block.map(({ segment }) => Number(segment.start) || 0);
    const ends = block.map(({ segment }, i) => Number(segment.end) || starts[i]);
    const texts = block.map(({ segment }) => String(segment.text || '').trim());
    const weights = texts.map(readingWeight);
    const best = [0].concat(Array(n).fill(Infinity)); const cut = Array(n + 1).fill(0);
    for (let i = 1; i <= n; i++) {
      let weight = 0;
      for (let j = i - 1; j >= 0; j--) {
        weight += weights[j];
        const dur = ends[i - 1] - starts[j];
        if (dur > 110 && i - j > 1) break;
        const size = Math.max(dur / PARA.targetSec, weight / PARA.targetW);
        let cost = 12 * (size - 1) ** 2;
        if (size < 0.35 && !(j === 0 && i === n)) cost += 6;
        if (dur > PARA.hardSec || weight > PARA.hardW) cost += 999;
        if (i < n) cost -= boundaryReward(texts[i - 1].slice(-1), starts[i] - ends[i - 1], texts[i]);
        if (best[j] + cost < best[i]) { best[i] = best[j] + cost; cut[i] = j; }
      }
    }
    const bounds = []; let i = n;
    while (i > 0) { bounds.push([cut[i], i]); i = cut[i]; }
    return bounds.reverse().map(([j, k]) => ({ start: starts[j], items: block.slice(j, k) }));
  }
  function groupSegments(segments) {
    // 优先级 1:任务里存的 AI 语义断点(「智能分段」生成,paragraphs=每段首句下标)
    const stored = state.task && Array.isArray(state.task.paragraphs) ? [...new Set(state.task.paragraphs.filter((n) => Number.isInteger(n) && n >= 0 && n < segments.length))].sort((a, b) => a - b) : [];
    if (stored.length) {
      if (stored[0] !== 0) stored.unshift(0);
      const paras = [];
      for (let b = 0; b < stored.length; b++) {
        const from = stored[b], to = b + 1 < stored.length ? stored[b + 1] : segments.length;
        if (to <= from) continue;
        paras.push({ start: Number(segments[from].start) || 0, items: segments.slice(from, to).map((segment, k) => ({ segment, index: from + k })) });
      }
      if (paras.length) return paras;
    }
    // 优先级 2:启发式 DP——超长停顿先切块,块内选全局最优,断点吸向问句/句号/停顿/转折词
    const blocks = []; let cur = []; let prevEnd = 0;
    segments.forEach((segment, index) => {
      const start = Number(segment.start) || 0;
      if (cur.length && start - prevEnd > PARA.blockGap) { blocks.push(cur); cur = []; }
      cur.push({ segment, index });
      prevEnd = Number(segment.end) || start;
    });
    if (cur.length) blocks.push(cur);
    const paras = [];
    blocks.forEach((block) => paras.push(...segmentBlock(block)));
    return paras;
  }
  /* ---------- 搜索(0.12.5 重写) ----------
     旧实现是「过滤」:命中段落留下、其余 hidden,既不标出命中词、也没有第几处/共几处,
     所以 18 处命中在页面上看起来就只有「某些段落里有」。现在改成:
     全部命中打 <mark> → 当前那处高亮 → ‹ › 逐个跳 → 自动滚到视野中央 → 命中在折叠段落里就自动展开。
     「仅显示命中段落」作为可选项挪进 ⋯ 菜单。 */
  const PANEL_MAP = { transcript: { root: '#segments', row: '.para' }, subtitles: { root: '#subtitles', row: '.subtitle-row' }, chapters: { root: '#chapters', row: '.chapter' } };
  function activePanel() {
    const tab = $('[data-left-tab][aria-selected="true"]');
    const conf = PANEL_MAP[(tab && tab.dataset.leftTab) || 'transcript'] || PANEL_MAP.transcript;
    return { root: $(conf.root), rowSel: conf.row };
  }
  function syncSearchPlaceholder() {
    const input = $('#transcript-search'); if (!input) return;
    const tab = $('[data-left-tab][aria-selected="true"]');
    const key = (tab && tab.dataset.leftTab) || 'transcript';
    const n = ((state.task && state.task.segments) || []).length;
    input.placeholder = key === 'transcript' ? (n ? `搜索 ${n} 条转录` : '搜索转录内容') : key === 'subtitles' ? '搜索字幕' : '搜索章节';
  }
  function clearHits(root) {
    if (!root) return;
    $$('mark.vt-hit', root).forEach((mark) => mark.replaceWith(document.createTextNode(mark.textContent)));
    root.normalize();
    $$('.has-hit', root).forEach((node) => node.classList.remove('has-hit'));
  }
  function markHits(root, rowSel, query) {
    const hits = []; if (!root || !query) return hits;
    const needle = query.toLocaleLowerCase();
    $$(rowSel, root).forEach((row) => {
      // 只标正文文本;时间戳按钮、展开按钮、段落工具里的字不参与匹配
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          const parent = node.parentElement;
          if (!parent || parent.closest('.timestamp,.segment-tools,.para-expand,.edit-box')) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      const targets = []; let node;
      while ((node = walker.nextNode())) targets.push(node); // 先收集再改,边走边改会让 walker 失效
      let rowHit = false;
      targets.forEach((textNodeRef) => {
        const text = textNodeRef.nodeValue, hay = text.toLocaleLowerCase();
        let at = hay.indexOf(needle); if (at < 0) return;
        const frag = document.createDocumentFragment(); let last = 0;
        while (at >= 0) {
          if (at > last) frag.append(document.createTextNode(text.slice(last, at)));
          const mark = document.createElement('mark'); mark.className = 'vt-hit'; mark.textContent = text.slice(at, at + query.length);
          frag.append(mark); hits.push(mark); rowHit = true;
          last = at + query.length; at = hay.indexOf(needle, last);
        }
        if (last < text.length) frag.append(document.createTextNode(text.slice(last)));
        textNodeRef.replaceWith(frag);
      });
      if (rowHit) row.classList.add('has-hit');
    });
    return hits;
  }
  function updateSearchUI() {
    const has = Boolean(search.query), total = search.hits.length;
    const nav = $('#search-nav'); if (nav) nav.hidden = !has;
    const count = $('#search-count');
    if (count) { count.textContent = total ? `${search.index + 1}/${total}` : '0/0'; count.classList.toggle('is-none', has && !total); }
    ['#search-prev', '#search-next'].forEach((sel) => { const node = $(sel); if (node) node.disabled = total < 2; });
    const clear = $('#search-clear'); if (clear) clear.disabled = !has;
    // 退出搜索态后如果查询还在,让搜索图标保持点亮,提示「还有筛选生效中」
    const toggle = $('#search-toggle'); if (toggle) toggle.dataset.hasQuery = String(has);
    const { root } = activePanel();
    if (root) {
      root.classList.toggle('filter-matches', search.filter && has && total > 0);
      root.classList.toggle('search-empty', has && !total);
    }
  }
  function gotoHit(target, scroll = true) {
    const total = search.hits.length;
    if (!total) { search.index = -1; updateSearchUI(); return; }
    search.index = ((target % total) + total) % total;
    search.hits.forEach((mark) => mark.classList.remove('is-current'));
    const current = search.hits[search.index]; current.classList.add('is-current');
    // 命中落在折叠段落里时先展开,否则 -webkit-line-clamp 会把它藏在裁掉的行里
    const collapsed = current.closest('.para.is-collapsible:not(.is-expanded)');
    if (collapsed) { const expand = $('.para-expand', collapsed); if (expand) expand.click(); }
    if (scroll) scrollElementIntoView(current, { block: 'center' });
    updateSearchUI();
  }
  function runSearch({ resetIndex = true, scroll = true } = {}) {
    const input = $('#transcript-search');
    const query = String((input ? input.value : search.query) || '').trim();
    // 三个面板的旧标记都要清:切 tab 时上一个面板可能还留着 mark
    Object.values(PANEL_MAP).forEach(({ root: sel }) => {
      const node = $(sel); if (!node) return;
      clearHits(node); node.classList.remove('filter-matches', 'search-empty');
    });
    search.query = query; state.transcriptQuery = query;
    const { root, rowSel } = activePanel();
    search.hits = query ? markHits(root, rowSel, query) : [];
    if (resetIndex || search.index >= search.hits.length) search.index = search.hits.length ? 0 : -1;
    if (search.hits.length) gotoHit(search.index < 0 ? 0 : search.index, scroll);
    else updateSearchUI();
  }
  // 重渲染后(翻译分批回填、保存片段、切分段模式)重新套用当前搜索,但不跳不滚。
  function applyTranscriptFilter() { runSearch({ resetIndex: false, scroll: false }); }
  function scheduleSearch() {
    if (search.composing) return; // 输入法组字中,等 compositionend 再搜
    clearTimeout(search.timer); search.timer = setTimeout(() => runSearch({ resetIndex: true, scroll: true }), 140);
  }
  function clearSearch() {
    const input = $('#transcript-search'); if (input) input.value = '';
    clearTimeout(search.timer); runSearch({ resetIndex: true, scroll: false });
    if (input) input.focus();
  }
  /* ---------- 指挥条两态(0.12.6) ----------
     浏览态:tabs + 工具组,搜索缩成一个图标;搜索态:整行让给搜索框(输入框能拿到 ~280px)。
     两态行高都是 34px,所以切换时下方转录不位移。 */
  function openSearch() {
    const bar = $('#transcript-commandbar'); if (!bar) return;
    bar.dataset.mode = 'search';
    const input = $('#transcript-search'); if (input) { input.focus(); input.select(); }
  }
  function closeSearch() {
    const bar = $('#transcript-commandbar'); if (!bar) return;
    bar.dataset.mode = 'browse';
    const toggle = $('#search-toggle'); if (toggle) toggle.focus();
  }
  function renderSegments(segments) {
    const root = $('#segments'); root.replaceChildren(); root.classList.remove('search-empty'); $('#segment-count').textContent = segments.length;
    if (!segments.length) { root.append(textNode('div', '没有真实转录片段。请上传包含清晰语音的媒体并等待转录成功。', 'empty-copy')); return; }
    const fragment = document.createDocumentFragment();
    groupSegments(segments).forEach((para) => {
      const article = document.createElement('article'); article.className = 'para';
      const time = textNode('button', formatTime(para.start), 'timestamp'); time.type = 'button'; time.ariaLabel = seekActionLabel(para.start); time.title = seekActionLabel(para.start); time.onclick = (event) => { temporalTrace(event); seek(para.start, para.items[0].index); };
      const text = document.createElement('p'); text.className = 'para-text';
      para.items.forEach(({ segment, index }) => {
        const sent = textNode('span', `${segment.text} `, 'sent'); sent.dataset.index = String(index); sent.title = '单击跳转当前播放器 · 双击编辑';
        sent.onclick = (event) => { temporalTrace(event); seek(segment.start, index); };
        sent.ondblclick = (event) => { event.preventDefault(); openEditor(index, article); };
        text.append(sent);
      });
      article.append(time, text);
      const paraText = para.items.map(({ segment }) => segment.text).join(' ');
      if (paraText.length > 280) {
        article.classList.add('is-collapsible');
        const expand = textNode('button', '展开段落', 'para-expand'); expand.type = 'button'; expand.setAttribute('aria-expanded', 'false');
        expand.onclick = () => { const open = article.classList.toggle('is-expanded'); expand.setAttribute('aria-expanded', String(open)); expand.textContent = open ? '收起段落' : '展开段落'; };
        article.append(expand);
      }
      if (state.task && state.showTranslation && Array.isArray(state.task.translations)) {
        const zh = para.items.map(({ index }) => state.task.translations[index]).filter(Boolean).join(' ');
        if (zh) article.append(textNode('p', zh, 'segment-zh'));
      }
      const tools = document.createElement('div'); tools.className = 'segment-tools';
      const copy = textNode('button', '复制本段'); copy.type = 'button'; copy.onclick = () => copyText(para.items.map(({ segment }) => segment.text).join(' '), '段落');
      tools.append(copy); article.append(tools);
      fragment.append(article);
    });
    root.append(fragment);
    applyTranscriptFilter();
  }
  function openEditor(index, container) {
    if ($('.edit-box', container)) return; const segment = state.task.segments[index];
    const sourceRevision=Number(state.task.content_revision)||0;
    const box = document.createElement('div'); box.className = 'edit-box'; const input = document.createElement('textarea'); input.value = segment.text; input.rows = 3; input.maxLength = 5000;
    const actions = document.createElement('div'); actions.className = 'edit-actions'; const save = textNode('button','保存','button primary'); save.type = 'button'; const cancel = textNode('button','取消','button ghost'); cancel.type = 'button'; actions.append(save,cancel); box.append(input,actions); container.append(box); input.focus(); input.select();
    const close = (force = false) => { if (!force && input.value !== segment.text && !window.confirm('片段有未保存的修改，确定放弃吗？')) return; box.remove(); };
    cancel.onclick = () => close(); input.addEventListener('keydown', event => { if (event.isComposing || event.keyCode === 229) return; if (event.key === 'Escape') close(); if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') save.click(); });
    save.onclick = async () => {
      const text=input.value.trim();if(!text){toast('片段文本不能为空','error');return;}save.disabled=true;
      try{
        const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/segments/${index}`,{
          method:'PATCH',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({text,expected_content_revision:sourceRevision}),
        });
        state.task.segments[index]=result.segment;
        state.task.translations=result.translations||[];
        state.task.translation_lang=result.translation_lang||null;
        state.task.translation_generation=result.translation_generation||null;
        state.task.translation_visible=Boolean(result.translation_visible);
        state.showTranslation=state.task.translation_visible&&state.task.translation_lang===currentLang();
        state.task.paragraphs=result.paragraphs||[];
        state.task.summary_md=result.summary_md||'';
        state.task.chapters=result.chapters||[];
        state.task.mindmap=result.mindmap||{};
        applyDerivativeMeta(result);
        if(notesEditorClose)notesEditorClose(true);
        close(true);
        renderSegments(state.task.segments);if(state.subtitlesRendered)renderSubtitles(state.task.segments);else invalidateSubtitles();
        renderChapters(state.task.chapters);renderMarkdown(state.task.summary_md);refreshMindmap();
        updateContentControls(state.task);populateConversationSelect();updateConversationToolbar(activeConversationThread());syncTranslationToggle();hideStaleHint();
        toast('片段已保存；旧分段、笔记、章节和知识图已失效','success');
      }catch(error){toast(error.message,'error');save.disabled=false;}
    };
  }
  function renderSubtitles(segments) {
    state.subtitlesRendered = true;
    const root = $('#subtitles'); root.replaceChildren(); if (!segments.length) { root.append(textNode('div','没有可展示的字幕。','empty-copy')); return; }
    const fragment=document.createDocumentFragment();
    segments.forEach((segment,index) => { const row = document.createElement('div'); row.className='subtitle-row'; const time=textNode('button',formatTime(segment.start)); time.type='button'; time.ariaLabel=seekActionLabel(segment.start);time.title=seekActionLabel(segment.start);time.onclick=(event)=>{temporalTrace(event);seek(segment.start,index);}; row.append(time,textNode('span',segment.text)); fragment.append(row); });
    root.append(fragment);
  }
  function invalidateSubtitles(){state.subtitlesRendered=false;const root=$('#subtitles');if(root){root.replaceChildren();root.classList.remove('filter-matches','search-empty');}}
  function ensureSubtitlesRendered(){if(!state.subtitlesRendered)renderSubtitles((state.task&&state.task.segments)||[]);}
  function renderChapters(chapters) {
    const root=$('#chapters'); root.replaceChildren(); if(!chapters.length){root.append(textNode('div','后端尚未为此任务生成章节。','empty-copy'));return;}
    const fragment=document.createDocumentFragment();
    [...chapters].sort((a,b)=>Number(a.start||0)-Number(b.start||0)).forEach(chapter=>{const card=document.createElement('article');card.className='chapter';const button=textNode('button',`${formatTime(chapter.start)} · ${chapter.title||'未命名章节'}`);button.type='button';button.ariaLabel=seekActionLabel(chapter.start);button.title=seekActionLabel(chapter.start);button.onclick=(event)=>{temporalTrace(event);seek(chapter.start);};card.append(button);if(chapter.summary)card.append(textNode('p',chapter.summary));fragment.append(card);});
    root.append(fragment);
  }
  function parseTimecode(value){
    const parts=String(value).split(':').map(Number);
    if(parts.length<2||parts.length>3||parts.some(part=>!Number.isFinite(part)))return null;
    return parts.reduce((total,part)=>total*60+part,0);
  }
  function normalizeTimecode(value){
    const parts=String(value).split(':');
    return parts.map(part=>String(Number(part)||0).padStart(2,'0')).join(':');
  }
  function appendWithTimestamps(parent, text){
    // AI 笔记既会给单点 [mm:ss]，也会给证据范围 [HH:MM:SS - HH:MM:SS]。
    // 两者都渲染成页内跳转按钮；范围点击起点，并完整保留开始/结束证据。
    const time='(\\d{1,3}:\\d{2}(?::\\d{2})?)';
    const re=new RegExp(`\\[\\s*${time}(?:\\s*[-–—~～至]\\s*${time})?\\s*\\]`,'g');let last=0,m;
    while((m=re.exec(text))){
      if(m.index>last) parent.append(document.createTextNode(text.slice(last,m.index)));
      const start=parseTimecode(m[1]),end=m[2]?parseTimecode(m[2]):null;
      if(start==null){parent.append(document.createTextNode(m[0]));last=re.lastIndex;continue;}
      const startLabel=normalizeTimecode(m[1]),endLabel=m[2]?normalizeTimecode(m[2]):'';
      const btn=document.createElement('button'); btn.type='button'; btn.className='ts-link';
      btn.dataset.start=String(start);if(end!=null)btn.dataset.end=String(end);
      btn.textContent=endLabel?`[${startLabel} – ${endLabel}]`:`[${startLabel}]`;
      const action=endLabel?`跳到 ${startLabel}，对应片段 ${startLabel} 至 ${endLabel}`:seekActionLabel(start);
      btn.ariaLabel=action;btn.title=action;btn.onclick=(event)=>{temporalTrace(event);seek(start);};
      parent.append(btn); last=re.lastIndex;
    }
    if(last<text.length) parent.append(document.createTextNode(text.slice(last)));
  }
  function appendInline(parent, text){
    const parts=String(text).split(/\*\*/);
    if(parts.length%2===0){appendWithTimestamps(parent, String(text));return;}
    parts.forEach((part,i)=>{if(part==='')return;if(i%2===1){const b=document.createElement('strong');appendWithTimestamps(b, part);parent.append(b);}else{appendWithTimestamps(parent, part);}});
  }
  function parseRow(row){return row.trim().replace(/^\||\|$/g,'').split('|').map(c=>c.trim());}
  function renderTable(root, rows){
    const table=document.createElement('table');let bodyStart=0,header=null;
    const isDivider=r=>/^[\s|:-]+$/.test(r)&&r.includes('-');
    if(rows.length>=2&&isDivider(rows[1])){header=parseRow(rows[0]);bodyStart=2;}
    if(header){const thead=document.createElement('thead'),tr=document.createElement('tr');header.forEach(c=>{const th=document.createElement('th');appendInline(th,c);tr.append(th);});thead.append(tr);table.append(thead);}
    const tbody=document.createElement('tbody');
    for(let r=bodyStart;r<rows.length;r++){const tr=document.createElement('tr');parseRow(rows[r]).forEach(c=>{const td=document.createElement('td');appendInline(td,c);tr.append(td);});tbody.append(tr);}
    table.append(tbody);root.append(table);
  }
  function renderMarkdownInto(root, markdown) {
    const lines=String(markdown).split(/\r?\n/);let list=null,ordered=false;
    for(let i=0;i<lines.length;i++){
      const line=lines[i];
      const heading=line.match(/^(#{1,3})\s+(.+)/);const ul=line.match(/^[-*]\s+(.+)/);const ol=line.match(/^\d+\.\s+(.+)/);const isTable=/^\s*\|(.+)\|\s*$/.test(line);
      if(heading){list=null;const h=document.createElement(`h${heading[1].length}`);appendInline(h,heading[2]);root.append(h);}
      else if(isTable){const rows=[];while(i<lines.length&&/^\s*\|(.+)\|\s*$/.test(lines[i])){rows.push(lines[i]);i++;}i--;list=null;renderTable(root,rows);}
      else if(ul||ol){const isOrd=!!ol;if(!list||ordered!==isOrd){list=document.createElement(isOrd?'ol':'ul');ordered=isOrd;root.append(list);}const li=document.createElement('li');appendInline(li,(ul||ol)[1]);list.append(li);}
      else if(line.trim()){list=null;const p=document.createElement('p');appendInline(p,line);root.append(p);}
      else{list=null;}
    }
  }
  function renderMarkdown(markdown) {
    const root=$('#notes'); root.replaceChildren(); root.classList.toggle('empty-copy',!markdown); if(!markdown){root.append(textNode('p','此任务没有已保存的 AI 笔记。生成操作会调用真实后端能力。'));return;}
    if(state.task&&state.task.summary_mode==='local_fallback'){
      const notice=document.createElement('aside');notice.className='notes-fallback-notice';
      notice.append(textNode('strong','AI 笔记尚未生成成功'));
      notice.append(textNode('p','下面是旧版本留下的本地临时提纲，不代表 AI 总结。点击“生成摘要”可重新生成，失败时不会覆盖现有内容。'));
      const details=document.createElement('details');details.className='notes-fallback-draft';
      details.append(textNode('summary','查看本地临时提纲'));
      const body=document.createElement('div');renderMarkdownInto(body,markdown);details.append(body);root.append(notice,details);return;
    }
    renderMarkdownInto(root, markdown);
  }
  async function aiHeaders(){if(!window.VTAI)return {};await window.VTAI.ready();return window.VTAI.headers();}
  function showStaleHint(){const hint=$('#notes-stale-hint');if(hint&&state.task&&state.task.summary_md)hint.hidden=false;}
  function hideStaleHint(){const hint=$('#notes-stale-hint');if(hint)hint.hidden=true;}
  function applyDerivativeMeta(result){
    if(!state.task||!result)return;
    ['content_revision','mindmap_revision','mindmap_source_signature','summary_mode'].forEach(key=>{
      if(Object.prototype.hasOwnProperty.call(result,key))state.task[key]=result[key];
    });
  }
  let notesEditorClose=null;
  function openNotesEditor(){
    if(notesEditorClose)return;
    const source=(state.task&&state.task.summary_md)||'';
    const sourceRevision=Number(state.task&&state.task.content_revision)||0;
    const sourceSignature=(state.task&&state.task.mindmap_source_signature)||'';
    if(!source){toast('没有可编辑的笔记，请先生成摘要','error');return;}
    const notes=$('#notes');notes.hidden=true;
    const box=document.createElement('div');box.className='edit-box notes-edit-box';
    const input=document.createElement('textarea');input.value=source;input.rows=14;input.maxLength=50000;
    const actions=document.createElement('div');actions.className='edit-actions';
    const save=textNode('button','保存','button primary');save.type='button';
    const cancel=textNode('button','取消','button ghost');cancel.type='button';
    actions.append(save,cancel);box.append(input,actions);notes.after(box);input.focus();
    const close=(force=false)=>{if(!force&&input.value!==source&&!window.confirm('笔记有未保存的修改，确定放弃吗？'))return;box.remove();notes.hidden=false;notesEditorClose=null;};
    notesEditorClose=()=>close(true);cancel.onclick=()=>close();
    input.addEventListener('keydown',event=>{if(event.isComposing||event.keyCode===229)return;if(event.key==='Escape')close();if((event.ctrlKey||event.metaKey)&&event.key==='Enter')save.click();});
    save.onclick=async()=>{
      const text=input.value.trim();if(!text){toast('笔记内容不能为空','error');return;}save.disabled=true;
      try{
        const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/summary`,{
          method:'PATCH',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({
            summary_md:text,
            expected_content_revision:sourceRevision,
            expected_summary_signature:sourceSignature,
          }),
        });
        state.task.summary_md=result.summary_md;state.task.mindmap={};applyDerivativeMeta(result);
        renderMarkdown(result.summary_md);refreshMindmap();close(true);hideStaleHint();
        toast('笔记已保存，知识图已按新内容重建','success');
      }catch(error){toast(error.message,'error');save.disabled=false;}
    };
  }
  const SVG_NS='http://www.w3.org/2000/svg';
  function logicKind(text,index,total){
    const value=String(text||'');
    if(/例如|比如|举例|案例|譬如|假设/.test(value))return '例子';
    if(/数据|研究|调查|证明|证据|实验|百分|\d+[%％]|原因是|因为/.test(value))return '证据';
    if(/因此|所以|总之|总结|结论|最终|建议|应该|意味着/.test(value)||index===total-1)return '结论';
    return '观点';
  }
  function evenlyPick(items,count){
    if(items.length<=count)return items;
    const picked=[],seen=new Set();
    for(let i=0;i<count;i++){const index=Math.round(i*(items.length-1)/Math.max(1,count-1));if(!seen.has(index)){seen.add(index);picked.push(items[index]);}}
    return picked;
  }
  function mapUnits(items,count){
    if(!items.length)return [];
    const unitCount=Math.min(items.length,Math.max(1,count)),units=[];
    for(let i=0;i<unitCount;i++){
      const start=Math.floor(i*items.length/unitCount),end=Math.max(start+1,Math.floor((i+1)*items.length/unitCount)),slice=items.slice(start,end);
      const text=slice.map(item=>String(item.text||'').trim()).filter(Boolean).join(' ').replace(/\s+/g,' ').trim();
      units.push({start:Number(slice[0].start||0),end:Number(slice[slice.length-1].end||slice[0].start||0),text,_index:slice[0]._index});
    }
    return units;
  }
  function fallbackChapters(segments){
    const count=Math.min(7,Math.max(4,Math.ceil(segments.length/7))),size=Math.ceil(segments.length/count),result=[];
    for(let i=0;i<count;i++){const slice=segments.slice(i*size,(i+1)*size);if(!slice.length)continue;result.push({title:`第 ${i+1} 部分`,start:slice[0].start,end:slice[slice.length-1].end,summary:slice[0].text});}
    return result;
  }
  /* ── 0.13.2 思维导图重做 ────────────────────────────────────────────────
     旧版拿 chapters + segments 当节点:chapters 是每 3 分钟等分切一刀、标题取
     那一秒的转录原句(实测 0/181/363/543/725/905 秒),叶子是 segment.text 截断
     到 42 字,而「观点/证据/例子/结论」是 logicKind() 用正则匹配关键词编出来的
     ——"大家好"被判成观点、"数据要实时同步吗?"因为含"数据"被判成证据。
     内容本身没信息量,再怎么调字号和布局都不会好用。

     AI 笔记(summary_md)里本来就有一棵真树:## 主干 / ### 分支 / 要点 + 时间戳,
     全是 AI 提炼过的短语。改用它。 */
  function notesTree(task){
    const md=String(task.summary_md||'');if(!md.trim())return null;
    const segments=task.segments||[];
    const nearestIndex=time=>{let found=0;for(let i=0;i<segments.length;i++){if(Number(segments[i].start||0)<=time)found=i;else break;}return found;};
    const stripMd=text=>String(text)
      .replace(/^#+\s*/,'').replace(/!\[([^\]]*)\]\([^)]+\)/g,'$1').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1')
      .replace(/\*\*/g,'').replace(/__/g,'').replace(/`/g,'').replace(/<br\s*\/?\s*>/gi,' ').replace(/\s+/g,' ').trim();
    const dropPrefix=text=>text.replace(/^(主干|分支|要点|小节)\s*[:：]\s*/,'').trim();
    const timeOf=text=>{const m=String(text).match(/\[?(\d{1,2}):(\d{2})(?::(\d{2}))?\]?/);if(!m)return null;
      return m[3]?Number(m[1])*3600+Number(m[2])*60+Number(m[3]):Number(m[1])*60+Number(m[2]);};
    const dropTime=text=>String(text).replace(/[\[（(]?\s*\d{1,2}:\d{2}(?::\d{2})?\s*[\]）)]?/g,'').replace(/[，,。;；]\s*$/,'').trim();
    const clean=text=>dropTime(stripMd(text));
    const shortTitle=text=>{const value=clean(text),split=value.split(/[：:。；;，,]/)[0].trim();return (split||value).slice(0,22)+(split.length>22?'…':'');};
    const inferKind=(label,text='')=>{
      const value=`${label} ${text}`;
      if(/Grilling|Brainstorming|Explore|框架/.test(value))return '框架';
      if(/避坑|不要|避免|误区|风险/.test(value))return '避坑';
      if(/建议|推荐|选择|选型|组合|结论/.test(value))return '建议';
      if(/步骤|第一步|第二步|第三步|流程/.test(value))return '步骤';
      if(/维度|能力|支持|成本|规范|原则|输出/.test(value))return '维度';
      return '要点';
    };
    const nodes=[{id:'root',parent:null,type:'root',kind:'主线',label:task.title||'整条视频',text:'',time:0,segmentIndex:0}];
    const summary=[];let summaryMode=false,trunk=null,branch=null,ti=0,bi=0,pi=0;
    const lines=md.split(/\r?\n/);
    const appendText=(host,value)=>{if(!host||!value)return;host.text=host.text?`${host.text}\n${value}`:value;};
    const tableCells=line=>line.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(cell=>cell.trim());
    const pointFrom=(raw,host,forcedLabel=null,forcedKind=null)=>{
      if(!host)return;
      const rawValue=String(raw).trim(),time=timeOf(rawValue);
      let label=forcedLabel,body=rawValue;
      const bold=/^\*\*([^*]+)\*\*\s*[:：]?\s*(.*)$/.exec(rawValue);
      if(!label&&bold){label=clean(bold[1]);body=bold[2]||bold[1];}
      if(!label){const colon=/^([^：:]{2,22})[：:]\s*(.+)$/.exec(stripMd(rawValue));if(colon){label=clean(colon[1]);body=colon[2];}}
      const text=clean(body),safeLabel=label||shortTitle(text);
      if(!safeLabel&&!text)return;
      nodes.push({id:`p${pi++}`,parent:host.id,type:'point',kind:forcedKind||inferKind(safeLabel,text),
        label:safeLabel||'要点',text:text||safeLabel,time,segmentIndex:null});
    };
    for(let i=0;i<lines.length;i++){
      const line=lines[i].trim();if(!line)continue;
      if(/^#{1,2}\s+/.test(line)&&!/^#{3,}/.test(line)){
        const label=dropPrefix(stripMd(line));
        if(/^(内容总结|总结|概述|概要|摘要|总览|简介)$/.test(label)){summaryMode=true;trunk=null;branch=null;continue;}
        summaryMode=false;trunk={id:`t${ti++}`,parent:'root',type:'trunk',kind:'主干',label,text:'',time:null,segmentIndex:null};
        nodes.push(trunk);branch=null;continue;
      }
      if(/^#{3,}\s+/.test(line)){
        summaryMode=false;if(!trunk)continue;
        const label=dropPrefix(stripMd(line));
        branch={id:`b${bi++}`,parent:trunk.id,type:'branch',kind:'分支',label,text:'',time:null,segmentIndex:null};
        nodes.push(branch);continue;
      }
      // Markdown 对比表不能被略过。每一行变成一个完整对比节点，三列信息全部保留。
      if(/^\|.*\|$/.test(line)&&i+1<lines.length&&/^\|?\s*:?-{3,}/.test(lines[i+1].trim())){
        const host=branch||trunk,headers=tableCells(line);i+=2;
        for(;i<lines.length&&/^\|.*\|$/.test(lines[i].trim());i++){
          const cells=tableCells(lines[i]),label=clean(cells[0]);
          const detail=cells.slice(1).map((cell,index)=>`${clean(headers[index+1]||`方案 ${index+1}`)}：${clean(cell)}`).filter(part=>!part.endsWith('：')).join('；');
          pointFrom(lines[i],host,label,'对比');const node=nodes[nodes.length-1];if(node&&node.type==='point')node.text=detail||label;
        }
        i-=1;continue;
      }
      if(/^([-*+]|\d+[.)])\s+/.test(line)){
        summaryMode=false;pointFrom(line.replace(/^([-*+]|\d+[.)])\s+/,''),branch||trunk);continue;
      }
      // 普通正文同样是知识，不再像旧版那样静默丢弃。章节简介写进章节卡，内容总结写进根节点。
      const paragraph=[line];
      while(i+1<lines.length){const next=lines[i+1].trim();if(!next){i+=1;break;}if(/^#{1,}|^([-*+]|\d+[.)])\s+|^\|.*\|$/.test(next))break;paragraph.push(next);i+=1;}
      const value=clean(paragraph.join(' '));
      if(summaryMode)summary.push(value);else appendText(branch||trunk,value);
    }
    nodes[0].text=summary.filter(Boolean).join('\n')||task.title||'整条视频';
    if(nodes.length<3)return null;
    // 标题行本身没有时间戳。两步回填:
    // ① 自下而上取子孙里最早的时间(必须 null-safe —— 早先版本没时间就返回 0,
    //    会把父节点的 min 一起污染成 00:00,点主干就跳回片头)
    // ② 仍然为空的(底下是表格/纯文字,没有带时间戳的列表项),按文档顺序向前填,
    //    用它上面最近一个已知时间 —— 笔记里的位置本来就对应视频里的位置
    const kids=new Map();nodes.forEach(node=>{if(node.parent){if(!kids.has(node.parent))kids.set(node.parent,[]);kids.get(node.parent).push(node);}});
    const earliest=node=>{
      const sub=(kids.get(node.id)||[]).map(earliest).filter(value=>value!=null);
      const all=[node.time,...sub].filter(value=>value!=null);
      node.time=all.length?Math.min(...all):null;return node.time;
    };
    nodes.filter(node=>node.type==='trunk').forEach(earliest);
    let carry=0;
    nodes.forEach(node=>{if(node.time==null)node.time=carry;else carry=node.time;});
    nodes.forEach(node=>{node.time=Number(node.time||0);node.segmentIndex=nearestIndex(node.time);});
    return nodes;
  }
  /* 没有 AI 笔记时的兜底:仍然用章节,但不再伪造「观点/证据/例子」这种标签 */
  function chapterTree(task){
    const segments=task.segments||[];if(!segments.length)return [];
    let chapters=[...(task.chapters||[])].sort((a,b)=>Number(a.start||0)-Number(b.start||0));
    if(!chapters.length)chapters=fallbackChapters(segments);
    if(chapters.length>10)chapters=evenlyPick(chapters,10);
    const nodes=[{id:'root',parent:null,type:'root',kind:'主线',label:task.title||'整条视频',text:task.title||'整条视频',time:0,segmentIndex:0}];
    chapters.forEach((chapter,index)=>{
      const start=Number(chapter.start||0),at=segments.findIndex(segment=>Number(segment.start||0)>=start);
      nodes.push({id:`t${index}`,parent:'root',type:'trunk',kind:'章节',
        label:String(chapter.title||`第 ${index+1} 段`).slice(0,24),
        text:chapter.summary||chapter.title||'',time:start,segmentIndex:at<0?0:at});
    });
    return nodes;
  }
  function buildMindmapData(task){
    const fromNotes=task.summary_mode==='local_fallback'?null:notesTree(task);
    if(fromNotes){state.mindmap.source='notes';return fromNotes;}
    state.mindmap.source='chapters';return chapterTree(task);
  }
  /* ── 0.14 双向知识树 ─────────────────────────────────────────────────
     HTML 卡片承担完整文字与交互，SVG 只承担连线。这样能同时做到自动换行、
     标准树形结构、拖拽缩放和四十个以上的详细知识节点。 */
  const MM_MIN_SCALE=.14,MM_MAX_SCALE=1.8,MM_CARD_GAP=330;
  // 0.14.6:整卡可拖。指针位移不到这个阈值就不算拖动，普通单击才不会被判成 1px 位移而写库。
  const MM_DRAG_THRESHOLD=4,MM_TITLE_MAX=80,MM_TEXT_MAX=4000;
  // contenteditable 用 plaintext-only 可以让粘贴自动去富文本；不支持的浏览器退回 true。
  const MM_EDIT_MODE=(()=>{const probe=document.createElement('div');try{probe.contentEditable='plaintext-only';return probe.contentEditable==='plaintext-only'?'plaintext-only':'true';}catch(_){return 'true';}})();
  function mindmapKids(nodes=state.mindmap.nodes){
    const kids=new Map();nodes.forEach(node=>{if(node.parent){if(!kids.has(node.parent))kids.set(node.parent,[]);kids.get(node.parent).push(node);}});return kids;
  }
  function visibleMindmapNodes(){
    const nodes=state.mindmap.nodes,kids=mindmapKids(nodes),visible=[];
    const walk=node=>{visible.push(node);if(state.mindmap.collapsed.has(node.id))return;(kids.get(node.id)||[]).forEach(walk);};
    if(nodes[0])walk(nodes[0]);return visible;
  }
  function applyMindmapTransform(){
    const stage=$('#mindmap .mm-canvas-stage');if(stage)stage.style.transform=`translate(${state.mindmap.x}px,${state.mindmap.y}px) scale(${state.mindmap.scale})`;
    updateMindmapMinimap();
  }
  function mmSetScale(value,focal=null){
    const host=$('#mindmap');if(!host)return;
    const old=state.mindmap.scale||1,next=Math.max(MM_MIN_SCALE,Math.min(MM_MAX_SCALE,value));
    const point=focal||{x:host.clientWidth/2,y:host.clientHeight/2};
    const worldX=(point.x-state.mindmap.x)/old,worldY=(point.y-state.mindmap.y)/old;
    state.mindmap.scale=next;state.mindmap.x=point.x-worldX*next;state.mindmap.y=point.y-worldY*next;
    applyMindmapTransform();
  }
  function zoomMindmap(factor){mmSetScale(state.mindmap.scale*factor);}
  function mmFoldAll(collapse){
    if(!collapse)state.mindmap.collapsed=new Set();
    else state.mindmap.collapsed=new Set(state.mindmap.nodes.filter(node=>node.type!=='root'&&node.childCount).map(node=>node.id));
    paintMindmap({fit:true});
  }
  function toggleMindmapNode(node){
    if(!node.childCount)return;const set=state.mindmap.collapsed;
    if(set.has(node.id))set.delete(node.id);else set.add(node.id);
    paintMindmap({fit:false});
    const el=$(`#mindmap .mm-card[data-id="${CSS.escape(node.id)}"]`);if(el)el.focus({preventScroll:true});
  }
  function setMindmapView(view){
    state.mindmap.view=view==='titles'?'titles':'full';
    for(const [id,active] of [['#mindmap-view-full',state.mindmap.view==='full'],['#mindmap-view-titles',state.mindmap.view==='titles']]){
      const button=$(id);if(button){button.classList.toggle('is-active',active);button.setAttribute('aria-pressed',String(active));}
    }
    paintMindmap({fit:true});
  }
  function mmCardElement(node){
    const card=document.createElement('article');card.className=`mm-card mm-${node.type}`;card.dataset.id=node.id;card.tabIndex=0;
    const head=document.createElement('div');head.className='mm-card-head';
    const badge=textNode('span',node.kind||'要点','mm-kind'),headActions=document.createElement('div');headActions.className='mm-head-actions';head.append(badge,headActions);
    if(node.childCount){
      const fold=document.createElement('button');fold.type='button';fold.className='mm-fold';
      const collapsed=state.mindmap.collapsed.has(node.id);fold.textContent=collapsed?'＋':'−';fold.setAttribute('aria-expanded',String(!collapsed));
      fold.setAttribute('aria-label',`${collapsed?'展开':'收起'} ${node.label}`);fold.addEventListener('click',event=>{event.stopPropagation();toggleMindmapNode(node);});headActions.append(fold);
    }
    const title=textNode('h3',node.label,'mm-card-title');card.append(head,title);
    if(node.text&&node.text!==node.label)card.append(textNode('p',node.text,'mm-card-text'));
    const actions=document.createElement('div');actions.className='mm-card-actions';
    const time=document.createElement('button');time.type='button';time.className='mm-time';time.textContent=formatTime(node.time);time.title='跳到视频对应时间';
    time.addEventListener('click',event=>{event.stopPropagation();selectMindmapNode(node,true);});actions.append(time);
    const edit=document.createElement('button');edit.type='button';edit.className='mm-edit';edit.textContent='编辑';edit.title='就地编辑节点标题与完整讲解';
    edit.addEventListener('click',event=>{event.stopPropagation();openMindmapEditor(node);});actions.append(edit);
    const ask=document.createElement('button');ask.type='button';ask.className='mm-ask';ask.textContent='询问 AI';
    ask.addEventListener('click',event=>{event.stopPropagation();selectMindmapNode(node,false);openAskForNode(node);});actions.append(ask);card.append(actions);
    // 0.14.6:拖动绑在整张卡片上，不再只认右上角手柄；按钮和编辑态由 startMindmapNodeDrag 内部放行。
    card.addEventListener('pointerdown',event=>startMindmapNodeDrag(event,node,card));
    card.addEventListener('click',()=>{if(card.dataset.mmDragged||card.classList.contains('is-editing'))return;selectMindmapNode(node,false);});
    card.addEventListener('dblclick',event=>{
      if(event.target.closest('button')||card.classList.contains('is-editing'))return;
      openMindmapEditor(node,{focus:event.target.closest('.mm-card-text')?'text':'title'});
    });
    card.addEventListener('keydown',event=>{if(card.classList.contains('is-editing'))return;/* 就地编辑时回车/方向键归输入，不再触发跳转与折叠 */if(event.key==='Enter'){event.preventDefault();selectMindmapNode(node,true);}else if(event.key==='ArrowRight'&&node.childCount&&state.mindmap.collapsed.has(node.id)){event.preventDefault();toggleMindmapNode(node);}else if(event.key==='ArrowLeft'&&node.childCount&&!state.mindmap.collapsed.has(node.id)){event.preventDefault();toggleMindmapNode(node);}});
    return card;
  }
  function renderMindmapMinimap(layouts,width,height){
    const host=$('#mindmap-minimap-canvas');if(!host)return;host.replaceChildren();
    const svg=document.createElementNS(SVG_NS,'svg');svg.setAttribute('viewBox',`0 0 ${width} ${height}`);svg.classList.add('mm-minimap-svg');
    layouts.forEach(layout=>{const rect=document.createElementNS(SVG_NS,'rect');rect.dataset.id=layout.node.id;rect.setAttribute('x',layout.left);rect.setAttribute('y',layout.top);rect.setAttribute('width',layout.width);rect.setAttribute('height',Math.max(10,layout.height));rect.classList.add(`mini-${layout.node.type}`);svg.append(rect);});
    const viewport=document.createElementNS(SVG_NS,'rect');viewport.classList.add('mm-minimap-viewport');svg.append(viewport);host.append(svg);state.mindmap.miniViewport=viewport;
    svg.addEventListener('click',event=>{const matrix=svg.getScreenCTM();const map=$('#mindmap');if(!matrix||!map)return;const point=svg.createSVGPoint();point.x=event.clientX;point.y=event.clientY;const world=point.matrixTransform(matrix.inverse());state.mindmap.x=map.clientWidth/2-world.x*state.mindmap.scale;state.mindmap.y=map.clientHeight/2-world.y*state.mindmap.scale;applyMindmapTransform();});
    updateMindmapMinimap();
  }
  function updateMindmapMinimap(){
    const box=state.mindmap.miniViewport,host=$('#mindmap');if(!box||!host||!state.mindmap.width)return;
    const scale=state.mindmap.scale||1;
    const width=Math.min(state.mindmap.width,host.clientWidth/scale),height=Math.min(state.mindmap.height,host.clientHeight/scale);
    box.setAttribute('x',Math.max(0,Math.min(state.mindmap.width-width,-state.mindmap.x/scale)));
    box.setAttribute('y',Math.max(0,Math.min(state.mindmap.height-height,-state.mindmap.y/scale)));
    box.setAttribute('width',width);box.setAttribute('height',height);
  }
  function updateMindmapEdges(){
    const layer=$('#mindmap .mm-link-layer'),layouts=state.mindmap.layouts;if(!layer||!layouts)return;layer.replaceChildren();
    [...layouts.values()].filter(layout=>layout.node.parent&&layouts.has(layout.node.parent)).forEach(layout=>{
      const parent=layouts.get(layout.node.parent),side=layout.side||1;
      const sx=parent.left+(side>0?parent.width:0),sy=parent.top+parent.height/2,tx=layout.left+(side>0?0:layout.width),ty=layout.top+layout.height/2,middle=(sx+tx)/2;
      const path=document.createElementNS(SVG_NS,'path');path.setAttribute('d',`M ${sx} ${sy} C ${middle} ${sy}, ${middle} ${ty}, ${tx} ${ty}`);path.classList.add('mm-link',`link-${layout.node.type}`);path.dataset.child=layout.node.id;layer.append(path);
    });
    if(state.mindmap.selected)selectMindmapNode(state.mindmap.selected,false);
  }
  function updateMindmapMinimapNode(nodeId){
    const layout=state.mindmap.layouts.get(nodeId),rect=$(`#mindmap-minimap-canvas rect[data-id="${CSS.escape(nodeId)}"]`);if(!layout||!rect)return;
    rect.setAttribute('x',layout.left);rect.setAttribute('y',layout.top);
  }
  /* 拖拽后的内容边界会变化。重新包住全部节点，但反向修正视口平移，
     让用户松手时节点和整张图都不跳；这也使导航图始终拥有完整的世界坐标。 */
  function reframeMindmapWorld(anchorId){
    const layouts=state.mindmap.layouts,stage=$('#mindmap .mm-canvas-stage'),links=$('#mindmap .mm-link-layer');
    if(!layouts?.size||!stage||!links)return;
    const values=[...layouts.values()],padding=64,scale=state.mindmap.scale||1;
    const anchor=layouts.get(anchorId)||values[0],screenX=state.mindmap.x+anchor.left*scale,screenY=state.mindmap.y+anchor.top*scale;
    const minX=Math.min(...values.map(item=>item.left)),minY=Math.min(...values.map(item=>item.top));
    const maxX=Math.max(...values.map(item=>item.left+item.width)),maxY=Math.max(...values.map(item=>item.top+item.height));
    const shiftX=padding-minX,shiftY=padding-minY,width=Math.max(1,Math.ceil(maxX-minX+padding*2)),height=Math.max(1,Math.ceil(maxY-minY+padding*2));
    values.forEach(layout=>{
      layout.left+=shiftX;layout.top+=shiftY;layout.baseLeft+=shiftX;layout.baseTop+=shiftY;
      const card=state.mindmap.elements.get(layout.node.id);if(card)card.style.transform=`translate(${layout.left}px,${layout.top}px)`;
    });
    stage.style.width=`${width}px`;stage.style.height=`${height}px`;links.setAttribute('viewBox',`0 0 ${width} ${height}`);
    state.mindmap.width=width;state.mindmap.height=height;
    state.mindmap.x=screenX-anchor.left*scale;state.mindmap.y=screenY-anchor.top*scale;
    updateMindmapEdges();renderMindmapMinimap(values,width,height);applyMindmapTransform();
  }
  async function persistMindmap({quiet=false}={}){
    if(!state.task||!state.taskId)return;
    const nodes=Object.fromEntries([...state.mindmap.overrides].filter(([id])=>state.mindmap.byId.has(id)));
    const positions=Object.fromEntries([...state.mindmap.positions].filter(([id])=>state.mindmap.byId.has(id)));
    try{
      const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/mindmap`,{
        method:'PATCH',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          nodes,positions,
          source_signature:state.task.mindmap_source_signature,
          expected_mindmap_revision:Number(state.task.mindmap_revision)||0,
        }),
      });
      state.task.mindmap=result.mindmap;applyDerivativeMeta(result);if(!quiet)toast('知识图修改已保存','success');
    }catch(error){toast(`知识图保存失败：${error.message}`,'error');}
  }
  function startMindmapNodeDrag(event,node,card){
    if(event.button!==0)return;
    // 按钮、链接、正在就地编辑的文字区各自保留原生行为，不当成拖动起点。
    if(event.target.closest('button,a,input,textarea,[contenteditable="true"],[contenteditable="plaintext-only"]'))return;
    if(card.classList.contains('is-editing'))return;
    const layout=state.mindmap.layouts.get(node.id);if(!layout)return;
    event.stopPropagation();
    const start={id:event.pointerId,x:event.clientX,y:event.clientY,left:layout.left,top:layout.top};
    let active=false;
    const move=moveEvent=>{
      if(moveEvent.pointerId!==start.id)return;
      const dx=moveEvent.clientX-start.x,dy=moveEvent.clientY-start.y;
      if(!active){
        // 没越过阈值就还是一次普通点击，不动节点、不写库，也不打断选中文字。
        if(Math.hypot(dx,dy)<MM_DRAG_THRESHOLD)return;
        active=true;card.classList.add('is-node-dragging');
        try{card.setPointerCapture(start.id);}catch(_){/* 指针已释放 */}
        try{window.getSelection().removeAllRanges();}catch(_){/* 无选区 */}
      }
      const scale=state.mindmap.scale||1;
      // 节点属于可扩展世界坐标，不再被初始自动布局的宽高夹住。
      layout.left=start.left+dx/scale;
      layout.top=start.top+dy/scale;
      card.style.transform=`translate(${layout.left}px,${layout.top}px)`;state.mindmap.positions.set(node.id,{dx:layout.left-layout.baseLeft,dy:layout.top-layout.baseTop});updateMindmapEdges();updateMindmapMinimapNode(node.id);
    };
    const finish=finishEvent=>{
      if(finishEvent.pointerId!==start.id)return;
      window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',finish);window.removeEventListener('pointercancel',finish);
      if(!active)return;
      card.classList.remove('is-node-dragging');
      try{card.releasePointerCapture(start.id);}catch(_){/* 已释放 */}
      // pointerup 之后浏览器还会补一个 click，打个标记让它别再触发选中；标记随后自清。
      card.dataset.mmDragged='1';
      reframeMindmapWorld(node.id);
      setTimeout(()=>{delete card.dataset.mmDragged;},0);
      persistMindmap({quiet:true});
    };
    window.addEventListener('pointermove',move);window.addEventListener('pointerup',finish);window.addEventListener('pointercancel',finish);
  }
  function paintMindmap({fit=true}={}){
    const host=$('#mindmap');if(!host)return;
    const old=host.querySelector('.mm-canvas-stage');if(old)old.remove();
    const nodes=visibleMindmapNodes();if(!nodes.length)return;
    const visibleIds=new Set(nodes.map(node=>node.id)),kids=mindmapKids(nodes);
    const stage=document.createElement('div');stage.className=`mm-canvas-stage is-${state.mindmap.view}`;
    const links=document.createElementNS(SVG_NS,'svg');links.classList.add('mm-link-layer');
    const cards=document.createElement('div');cards.className='mm-card-layer';stage.append(links,cards);host.append(stage);
    const elements=new Map();nodes.forEach(node=>{const card=mmCardElement(node);cards.append(card);elements.set(node.id,card);});
    const measures=new Map();elements.forEach((card,id)=>measures.set(id,{width:card.offsetWidth,height:card.offsetHeight}));
    const gap=state.mindmap.view==='full'?18:12,heightMemo=new Map();
    const subtreeHeight=node=>{if(heightMemo.has(node.id))return heightMemo.get(node.id);const own=measures.get(node.id).height,children=kids.get(node.id)||[];const total=children.length?children.reduce((sum,child)=>sum+subtreeHeight(child),0)+gap*(children.length-1):0;const value=Math.max(own,total);heightMemo.set(node.id,value);return value;};
    const root=nodes[0],rootKids=(kids.get(root.id)||[]).filter(node=>visibleIds.has(node.id));
    const leftCount=Math.floor(rootKids.length/2),leftRoots=rootKids.slice(0,leftCount),rightRoots=rootKids.slice(leftCount);
    const groupHeight=group=>group.length?group.reduce((sum,node)=>sum+subtreeHeight(node),0)+gap*(group.length-1):0;
    const leftHeight=groupHeight(leftRoots),rightHeight=groupHeight(rightRoots),rootHeight=measures.get(root.id).height,contentHeight=Math.max(rootHeight,leftHeight,rightHeight,360);
    const layouts=new Map();
    const place=(node,depth,side,top)=>{
      const measure=measures.get(node.id),area=subtreeHeight(node),centerX=side*(360+(depth-1)*MM_CARD_GAP);
      const layout={node,width:measure.width,height:measure.height,left:centerX-measure.width/2,top:top+(area-measure.height)/2,side,depth};layouts.set(node.id,layout);
      const children=kids.get(node.id)||[];if(children.length){const total=groupHeight(children);let cursor=top+(area-total)/2;children.forEach(child=>{place(child,depth+1,side,cursor);cursor+=subtreeHeight(child)+gap;});}
    };
    layouts.set(root.id,{node:root,width:measures.get(root.id).width,height:rootHeight,left:-measures.get(root.id).width/2,top:(contentHeight-rootHeight)/2,side:0,depth:0});
    let cursor=(contentHeight-leftHeight)/2;leftRoots.forEach(node=>{place(node,1,-1,cursor);cursor+=subtreeHeight(node)+gap;});
    cursor=(contentHeight-rightHeight)/2;rightRoots.forEach(node=>{place(node,1,1,cursor);cursor+=subtreeHeight(node)+gap;});
    const values=[...layouts.values()];values.forEach(layout=>{layout.baseLeft=layout.left;layout.baseTop=layout.top;const saved=state.mindmap.positions.get(layout.node.id)||{dx:0,dy:0};layout.left+=Number(saved.dx)||0;layout.top+=Number(saved.dy)||0;});
    const padding=64,minX=Math.min(...values.map(item=>item.left)),minY=Math.min(...values.map(item=>item.top)),maxX=Math.max(...values.map(item=>item.left+item.width)),maxY=Math.max(...values.map(item=>item.top+item.height));
    const shiftX=padding-minX,shiftY=padding-minY,width=Math.ceil(maxX-minX+padding*2),height=Math.ceil(maxY-minY+padding*2);
    values.forEach(layout=>{layout.left+=shiftX;layout.top+=shiftY;layout.baseLeft+=shiftX;layout.baseTop+=shiftY;const card=elements.get(layout.node.id);card.style.transform=`translate(${layout.left}px,${layout.top}px)`;card.classList.toggle('is-selected',state.mindmap.selected?.id===layout.node.id);});
    stage.style.width=`${width}px`;stage.style.height=`${height}px`;links.setAttribute('viewBox',`0 0 ${width} ${height}`);
    state.mindmap.width=width;state.mindmap.height=height;state.mindmap.layouts=layouts;state.mindmap.elements=elements;updateMindmapEdges();renderMindmapMinimap(values,width,height);
    const count=type=>state.mindmap.nodes.filter(node=>node.type===type).length;
    $('#mindmap-count').textContent=state.mindmap.source==='notes'?`${count('trunk')} 主干，${count('branch')} 分支，${count('point')} 个详细要点`:`${count('trunk')} 个章节，生成 AI 笔记后可获得完整知识结构`;
    const toggle=$('#mindmap-toggle-all');if(toggle)toggle.textContent=state.mindmap.collapsed.size?'全部展开':'收起全部';
    // 标签页退到后台时 requestAnimationFrame 会暂停，视图切换后仍要可靠地完成适配。
    if(fit)setTimeout(fitMindmap,0);else applyMindmapTransform();
  }
  function renderMindmap(task){
    state.mindmapRendered=true;
    const host=$('#mindmap'),empty=$('#mindmap-empty');if(!host||!empty)return;
    const pending=mmFlushEdit();// 轮询刷新可能撞上就地编辑，先把已输入的内容收好
    const svg=$('#mindmap-canvas');if(svg)svg.hidden=true;const detail=$('#mindmap-detail');if(detail)detail.hidden=true;
    const old=host.querySelector('.mm-canvas-stage');if(old)old.remove();
    const nodes=buildMindmapData(task),saved=task.mindmap&&task.mindmap.source_signature===task.mindmap_source_signature?task.mindmap:{};
    state.mindmap.overrides=new Map(Object.entries(saved.nodes||{}));state.mindmap.positions=new Map(Object.entries(saved.positions||{}));
    if(pending)state.mindmap.overrides.set(pending.id,pending.value);
    nodes.forEach(node=>{node.originalLabel=node.label;node.originalText=node.text;const override=state.mindmap.overrides.get(node.id);if(override){node.label=override.label||node.label;node.text=String(override.text||'');}});
    state.mindmap.nodes=nodes;state.mindmap.byId=new Map(nodes.map(node=>[node.id,node]));
    state.mindmap.overrides=new Map([...state.mindmap.overrides].filter(([id])=>state.mindmap.byId.has(id)));state.mindmap.positions=new Map([...state.mindmap.positions].filter(([id])=>state.mindmap.byId.has(id)));
    state.mindmap.selected=null;state.mindmap.collapsed=new Set();state.mindmap.view='full';state.mindmap.fitted=false;state.mindmap.layoutMeasured=false;
    if(!nodes.length){empty.hidden=false;empty.textContent='转录完成后，系统会在这里整理整条视频的知识结构。';$('#mindmap-count').textContent='暂无节点';return;}
    empty.hidden=true;const counts=new Map();nodes.forEach(node=>{if(node.parent)counts.set(node.parent,(counts.get(node.parent)||0)+1);});nodes.forEach(node=>{node.childCount=counts.get(node.id)||0;});
    setMindmapView('full');
  }
  function invalidateMindmap(message='首次打开思维导图时加载知识结构。'){
    state.mindmapRendered=false;state.mindmap.nodes=[];state.mindmap.byId=new Map();state.mindmap.layouts=new Map();state.mindmap.elements=new Map();state.mindmap.width=0;state.mindmap.height=0;state.mindmap.layoutMeasured=false;
    const host=$('#mindmap');if(host){const old=host.querySelector('.mm-canvas-stage');if(old)old.remove();}
    const empty=$('#mindmap-empty');if(empty){empty.hidden=false;empty.textContent=message;}
    const count=$('#mindmap-count');if(count)count.textContent='打开后加载';
  }
  function ensureMindmapRendered(){if(!state.mindmapRendered)renderMindmap(state.task||{segments:[],chapters:[]});}
  function refreshMindmap(){state.mindmapRendered=false;const active=$('[data-right-tab="mindmap"][aria-selected="true"]');if(active)renderMindmap(state.task||{segments:[],chapters:[]});}
  function fitMindmap(){
    const host=$('#mindmap');if(!host||!state.mindmap.width||!state.mindmap.height)return;
    const scale=Math.max(MM_MIN_SCALE,Math.min(1,(host.clientWidth-28)/state.mindmap.width,(host.clientHeight-28)/state.mindmap.height));
    state.mindmap.scale=scale;state.mindmap.x=(host.clientWidth-state.mindmap.width*scale)/2;state.mindmap.y=(host.clientHeight-state.mindmap.height*scale)/2;state.mindmap.fitted=true;applyMindmapTransform();
  }
  /* 从知识图跳时间时，不能只让音频在后台响。知识图的全屏、播放器折叠和
     专注模式都是阅读状态，不该成为“跳到视频”的障碍。先恢复一个能看见
     画面的普通工作区，再在下一帧 seek，节点位置、缩放和编辑状态都不重置。 */
  function revealVideoForTimestampJump(){
    let restored=false;
    if(state.mindmap.fullscreen){setMindmapFullscreen(false,{fit:false});restored=true;}
    if(document.body.classList.contains('vt-focus-mode')){setFocusMode(false);restored=true;}
    if(document.body.classList.contains('player-collapsed')){setPlayerCollapsed(false);restored=true;}
    return restored;
  }
  function jumpMindmapToVideo(node){
    if(!node)return;
    const restored=revealVideoForTimestampJump();
    const play=()=>{setMobilePane('transcript',{top:true});seek(node.time,node.segmentIndex);};
    // 默认双栏没有任何状态需要恢复：立即在左侧原播放器跳转，导图不闪、不重排。
    if(!restored){play();return;}
    // 只有用户主动全屏/专注/折叠后，才等待画面重新可见再播放，避免后台只有声音。
    requestAnimationFrame(()=>requestAnimationFrame(()=>{applyMindmapTransform();play();}));
  }
  function selectMindmapNode(node,jump){
    state.mindmap.selected=node;
    $$('#mindmap .mm-card').forEach(el=>el.classList.toggle('is-selected',el.dataset.id===node.id));
    const lineage=new Set();let cursor=node;while(cursor){lineage.add(cursor.id);cursor=state.mindmap.byId.get(cursor.parent);}
    $$('#mindmap .mm-link').forEach(path=>path.classList.toggle('is-active',lineage.has(path.dataset.child)));
    if(jump)jumpMindmapToVideo(node);
  }
  /* ── 0.14.6 就地编辑 ───────────────────────────────────────────────────
     双击节点直接在卡片上改字，不再弹模态框。标题和正文用 contenteditable，
     保存/取消/恢复原文放进卡片内的临时工具条。 */
  function mmNormalize(value){return String(value||'').replace(/\u00a0/g,' ').replace(/\n{3,}/g,'\n\n').trim();}
  function mmReadEdit(session){
    const {node,title,text}=session;
    return {label:mmNormalize(title.innerText.replace(/\s+/g,' ')),text:text?mmNormalize(text.innerText):mmNormalize(node.text)};
  }
  function mmEditSessionEnd(){
    const session=state.mindmap.editSession;if(!session)return;
    document.removeEventListener('pointerdown',session.outside,true);
    [session.title,session.text].forEach(el=>{if(!el)return;el.removeAttribute('contenteditable');el.classList.remove('is-editing-field');delete el.dataset.placeholder;});
    session.card.classList.remove('is-editing');
    const bar=session.card.querySelector('.mm-edit-actions');if(bar)bar.remove();
    const actions=session.card.querySelector('.mm-card-actions');if(actions)actions.hidden=false;
    state.mindmap.editSession=null;state.mindmap.editing=null;document.body.classList.remove('vt-map-editing');
  }
  // 整页重绘（轮询刷新）撞上编辑中：把已输入的内容落成 override 再交回去，别冲掉用户刚打的字。
  function mmFlushEdit(){
    const session=state.mindmap.editSession;if(!session)return null;
    const id=session.node.id,{label,text}=mmReadEdit(session);
    mmEditSessionEnd();
    return label?{id,value:{label:label.slice(0,MM_TITLE_MAX),text:text.slice(0,MM_TEXT_MAX)}}:null;
  }
  function openMindmapEditor(node,{focus='title'}={}){
    const card=state.mindmap.elements&&state.mindmap.elements.get(node.id);if(!card)return;
    if(state.mindmap.editing===node.id)return;
    if(state.mindmap.editSession)commitMindmapEdit();
    const title=card.querySelector('.mm-card-title');if(!title)return;
    // 「只看标题」视图下正文本来就不显示，这时只编标题，不强行把它撑出来。
    const titlesOnly=state.mindmap.view==='titles';
    let text=titlesOnly?null:card.querySelector('.mm-card-text');
    if(!text&&!titlesOnly){text=textNode('p',node.text||'','mm-card-text');card.insertBefore(text,card.querySelector('.mm-card-actions'));}
    state.mindmap.editing=node.id;card.classList.add('is-editing');document.body.classList.add('vt-map-editing');
    const actions=card.querySelector('.mm-card-actions');if(actions)actions.hidden=true;
    [title,text].forEach(el=>{if(!el)return;el.contentEditable=MM_EDIT_MODE;el.spellcheck=false;el.classList.add('is-editing-field');});
    if(text)text.dataset.placeholder='补充观点、依据、例子和结论';
    const bar=document.createElement('div');bar.className='mm-edit-actions';
    const restore=document.createElement('button');restore.type='button';restore.className='mm-edit-restore';restore.textContent='恢复原文';restore.title='丢弃修改，回到 AI 生成的原始文案';
    const hint=textNode('span',text?'⌘/Ctrl+Enter 保存 · Esc 取消':'Enter 保存 · Esc 取消','mm-edit-hint');
    const cancel=document.createElement('button');cancel.type='button';cancel.className='mm-edit-cancel';cancel.textContent='取消';
    const save=document.createElement('button');save.type='button';save.className='mm-edit-save';save.textContent='保存';
    bar.append(restore,hint,cancel,save);card.append(bar);
    restore.addEventListener('click',event=>{event.stopPropagation();restoreMindmapNode();});
    cancel.addEventListener('click',event=>{event.stopPropagation();cancelMindmapEdit();});
    save.addEventListener('click',event=>{event.stopPropagation();commitMindmapEdit();});
    const keydown=event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();cancelMindmapEdit();return;}
      if(event.key!=='Enter')return;
      // 正文里回车是换行，要 ⌘/Ctrl+Enter 才保存；标题里回车直接保存。
      if(!(text&&event.target===text)||event.metaKey||event.ctrlKey){event.preventDefault();event.stopPropagation();commitMindmapEdit();}
    };
    const grow=()=>{const layout=state.mindmap.layouts.get(node.id);if(!layout)return;layout.height=card.offsetHeight;updateMindmapEdges();};
    [title,text].forEach(el=>{if(!el)return;el.addEventListener('keydown',keydown);el.addEventListener('input',grow);});
    const outside=event=>{if(!card.contains(event.target))commitMindmapEdit();};
    document.addEventListener('pointerdown',outside,true);
    state.mindmap.editSession={node,card,title,text,outside};
    // 标签页退到后台时 requestAnimationFrame 会暂停，这里用 setTimeout 保证光标一定落进去。
    setTimeout(()=>{
      const target=(focus==='text'&&text)?text:title;target.focus();
      try{const range=document.createRange();range.selectNodeContents(target);range.collapse(false);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);}catch(_){/* 光标定位失败不影响输入 */}
    },0);
  }
  async function commitMindmapEdit(){
    const session=state.mindmap.editSession;if(!session)return;
    const node=session.node,raw=mmReadEdit(session);
    if(!raw.label){toast('节点标题不能为空','error');session.title.focus();return;}
    const truncated=raw.label.length>MM_TITLE_MAX||raw.text.length>MM_TEXT_MAX;
    const label=raw.label.slice(0,MM_TITLE_MAX),text=raw.text.slice(0,MM_TEXT_MAX);
    const changed=label!==node.label||text!==(node.text||'');
    node.label=label;node.text=text;
    if(changed)state.mindmap.overrides.set(node.id,{label,text});
    mmEditSessionEnd();paintMindmap({fit:false});
    if(truncated)toast(`内容超出上限，已截断到标题 ${MM_TITLE_MAX} 字 / 正文 ${MM_TEXT_MAX} 字`,'error');
    if(changed)await persistMindmap();
  }
  function cancelMindmapEdit(){
    if(!state.mindmap.editSession)return;
    mmEditSessionEnd();paintMindmap({fit:false});// 节点数据没动过，重绘即等于丢弃这次编辑
  }
  async function restoreMindmapNode(){
    const session=state.mindmap.editSession;if(!session)return;
    const node=session.node;node.label=node.originalLabel;node.text=node.originalText;state.mindmap.overrides.delete(node.id);
    mmEditSessionEnd();paintMindmap({fit:false});await persistMindmap();
  }
  function autoLayoutMindmap(){state.mindmap.positions.clear();paintMindmap({fit:true});persistMindmap({quiet:true});toast('节点已自动整理','success');}
  function setMindmapMinimap(visible){
    state.mindmap.miniVisible=Boolean(visible);const mini=$('#mindmap-minimap'),button=$('#mindmap-minimap-toggle');if(mini)mini.hidden=!state.mindmap.miniVisible;if(button){button.setAttribute('aria-pressed',String(state.mindmap.miniVisible));button.textContent=state.mindmap.miniVisible?'隐藏导航':'显示导航';}
  }
  function setMindmapFullscreen(enabled,{fit=true}={}){
    state.mindmap.fullscreen=Boolean(enabled);document.body.classList.toggle('vt-map-fullscreen',state.mindmap.fullscreen);const button=$('#mindmap-fullscreen');if(button){button.setAttribute('aria-pressed',String(state.mindmap.fullscreen));button.innerHTML=state.mindmap.fullscreen?'×&nbsp; 退出全屏':'⛶&nbsp; 全屏查看';}
    setTimeout(()=>{if(fit)fitMindmap();else applyMindmapTransform();},60);
  }
  function installMindmapGestures(){
    const host=$('#mindmap');if(!host)return;let drag=null;
    host.addEventListener('pointerdown',event=>{if(event.button!==0||event.target.closest('button,.mm-card'))return;drag={id:event.pointerId,x:event.clientX,y:event.clientY,ox:state.mindmap.x,oy:state.mindmap.y};host.classList.add('is-dragging');host.setPointerCapture(event.pointerId);});
    host.addEventListener('pointermove',event=>{if(!drag||event.pointerId!==drag.id)return;state.mindmap.x=drag.ox+event.clientX-drag.x;state.mindmap.y=drag.oy+event.clientY-drag.y;applyMindmapTransform();});
    const finish=event=>{if(!drag||event.pointerId!==drag.id)return;drag=null;host.classList.remove('is-dragging');try{host.releasePointerCapture(event.pointerId);}catch(_){/* 已释放 */}};
    host.addEventListener('pointerup',finish);host.addEventListener('pointercancel',finish);
    host.addEventListener('wheel',event=>{event.preventDefault();const rect=host.getBoundingClientRect();mmSetScale(state.mindmap.scale*Math.exp(-event.deltaY*.0012),{x:event.clientX-rect.left,y:event.clientY-rect.top});},{passive:false});
    window.addEventListener('resize',()=>{if(!$('#panel-mindmap')?.hidden)fitMindmap();});
  }
  function trustedXiaoePlaybackUrl(value) {
    const text=String(value||'').trim();if(!text||text.length>12000)return '';
    try{const url=new URL(text);if(url.protocol!=='https:'||url.username||url.password||(url.port&&url.port!=='443')||url.hostname.toLowerCase()!=='encrypt-k-vod.xet.tech'||!url.pathname.toLowerCase().endsWith('.m3u8')||!url.pathname.toLowerCase().includes('/drm/'))return '';return url.href;}catch(_){return '';}
  }
  function xiaoeDestroy(){if(state.xiaoeHls){try{state.xiaoeHls.destroy();}catch(_){/* 已释放 */}state.xiaoeHls=null;}}
  function xiaoePlaybackFailed(task,message){
    xiaoeDestroy();state.xiaoePlayback=null;state.xiaoePlaybackGeneration+=1;const shell=$('#player').closest('.player-shell');if(shell)delete shell.dataset.playerKey;configurePlayer(task);renderXiaoeBar();toast(message||'临时视频流已失效，已切回 MP3 音频。点「恢复视频画面」可重新取回画面。','error');
  }
  function mountXiaoePlayback(task,player,fallback,shell){
    const url=trustedXiaoePlaybackUrl(state.xiaoePlayback&&state.xiaoePlayback.videoUrl);if(!url)return false;
    player.pause();player.removeAttribute('src');player.load();player.hidden=false;fallback.hidden=true;shell.classList.remove('audio-mode');
    if(globalThis.Hls&&globalThis.Hls.isSupported()){
      const hls=new globalThis.Hls({enableWorker:true,lowLatencyMode:false,backBufferLength:90});state.xiaoeHls=hls;
      hls.on(globalThis.Hls.Events.ERROR,(_event,data)=>{if(state.xiaoeHls!==hls||!data||!data.fatal)return;xiaoePlaybackFailed(task,`小鹅通视频暂时无法播放（${data.details||'流已失效'}），已切回 MP3 音频。`);});
      hls.attachMedia(player);hls.loadSource(url);return true;
    }
    if(player.canPlayType('application/vnd.apple.mpegurl')){
      player.src=url;player.addEventListener('error',()=>xiaoePlaybackFailed(task),{once:true});return true;
    }
    return false;
  }
  function configurePlayer(task) {
    const player=$('#player'),fallback=$('#media-empty'),shell=player.closest('.player-shell');
    // 播放形态 key:媒体路径 / 平台视频 ID / 无媒体来源。与上次一致就不重建播放器。
    // 否则轮询刷新(processing→success、片段增多)会重载播放器并打断正在观看。
    const _bvid=(!task.media_path&&task.source_type==='bilibili')?bvidOf(task.source):null;
    const _ytid=(!task.media_path&&task.source_type==='youtube')?ytIdOf(task.source):null;
    const _dyid=(!task.media_path&&task.source_type==='douyin')?douyinIdOf(task.source):null;
    const _xiaoeHls=task.source_type==='xiaoe'&&trustedXiaoePlaybackUrl(state.xiaoePlayback&&state.xiaoePlayback.videoUrl);
    const playerKey=_xiaoeHls?`xiaoe-hls:${task.id}:${state.xiaoePlaybackGeneration}`:task.media_path?`media:${task.media_path}`:(_bvid?`bili:${_bvid}`:(_ytid?`yt:${_ytid}`:(_dyid?`douyin:${_dyid}`:`none:${task.source_type||''}`)));
    if(shell.dataset.playerKey===playerKey)return;
    shell.dataset.playerKey=playerKey;
    const oc=shell.querySelector('.audio-cover');if(oc)oc.remove();shell.classList.remove('audio-mode');
    xiaoeDestroy();
    biliDestroy(shell);
    const oy=shell.querySelector('.yt-frame');if(oy)oy.remove();ytDestroy();
    douyinDestroy(shell);
    if(_xiaoeHls&&mountXiaoePlayback(task,player,fallback,shell)){
      // HLS 只存在当前扩展会话；转录仍由后端保存的 MP3 完成。
    }else if(task.media_path){
      player.src=`/api/tasks/${encodeURIComponent(task.id)}/media`;player.hidden=false;fallback.hidden=true;
      // 只有真正的纯音频(录音 / 旧任务遗留音轨)才用音频卡片;平台任务已零存储,不会再落本地媒体
      if(task.source_type==='recording'||task.source_type==='xiaoe'||/\.(m4a|mp3|wav|ogg|aac|flac)$/.test((task.media_path||'').toLowerCase())){
        shell.classList.add('audio-mode');
        const cover=document.createElement('div');cover.className='audio-cover';
        cover.append(textNode('div','AUDIO','audio-icon'),textNode('div',task.title||'音频','audio-title'),textNode('div','音频轨 · 可点左侧时间戳跳转','audio-note'));
        shell.append(cover);
      }
    }else{
      player.removeAttribute('src');player.hidden=true;
      const bvid=task.source_type==='bilibili'?bvidOf(task.source):null;
      const ytid=task.source_type==='youtube'?ytIdOf(task.source):null;
      const dyid=task.source_type==='douyin'?douyinIdOf(task.source):null;
      if(bvid){
        // B站普通外链播放器没有公开 pause/play IFrame API。画面控制层拦住内嵌页的跳站入口，
        // 只用官方 t/autoplay 参数在当前详情页播放或暂停；底部原生控制栏仍可直接操作。
        fallback.hidden=true;
        biliMount(shell,bvid);
      }else if(ytid){
        // YouTube 零存储任务:官方 IFrame API,页内播放 + 精确 seek + 高亮跟随。
        // 挂载失败(脚本被墙/超时)就回落到下面的封面卡,不留空白。
        fallback.hidden=true;
        ytMount(shell,ytid).then((ok)=>{
          if(ok)return;
          const stale=shell.querySelector('.yt-frame');if(stale)stale.remove();
          fallback.hidden=false;renderOriginFallback(task,fallback);
        });
      }else if(dyid){
        // 抖音零存储任务:只把视频 ID 交给抖音官方网页播放器。
        // 视频流始终来自抖音，不经过本地服务，也不会落入任务媒体目录。
        fallback.hidden=true;
        const nonce=douyinNonce();
        const frame=document.createElement('iframe');
        frame.className='douyin-frame';frame.src=douyinEmbed(dyid,nonce);frame.title='抖音播放器';
        frame.allowFullscreen=true;frame.scrolling='no';frame.loading='eager';frame.referrerPolicy='no-referrer';
        frame.setAttribute('allow','autoplay; fullscreen; picture-in-picture');
        frame.width=DOUYIN_EMBED_WIDTH;frame.height=DOUYIN_EMBED_HEIGHT;
        const stage=douyinMount(shell,frame,dyid,nonce);
        let loaded=false;
        const failed=()=>{if(loaded||!frame.isConnected)return;douyinDestroy(shell);fallback.hidden=false;renderOriginFallback(task,fallback);};
        const loadTimer=setTimeout(failed,10000);
        frame.addEventListener('load',()=>{loaded=true;clearTimeout(loadTimer);stage.classList.add('is-ready');douyinPost('ping');},{once:true});
        frame.addEventListener('error',()=>{clearTimeout(loadTimer);failed();},{once:true});
      }else{
        fallback.hidden=false;renderOriginFallback(task,fallback);
      }
    }
    player.ontimeupdate=()=>{let active=-1;((state.task&&state.task.segments)||[]).forEach((segment,index)=>{if(Number(segment.start)<=player.currentTime)active=index;});const changed=active!==state.activeSegment;if(changed)state.activeSegment=active;highlightSegment(player.currentTime,{scroll:changed});};
  }
  function renderOriginFallback(task,fallback){
    const url=originLink(null);let open=fallback.querySelector('.open-origin');
    if(url){
      if(!open){open=document.createElement('a');open.className='button primary open-origin';open.target='vt-origin';fallback.append(open);}
      open.href=url;open.textContent=({bilibili:'去 B站 观看原视频',youtube:'去 YouTube 观看原视频',douyin:'去抖音观看原视频'})[task.source_type]||'打开原视频';
      const head=fallback.querySelector('strong');if(head)head.textContent='视频在原站观看';
      const tip=fallback.querySelector('p');if(tip)tip.textContent=task.source_type==='douyin'?'抖音官方播放器暂时无法载入，可前往原站继续观看。':'视频不存本地。点击任意时间戳，会在原站打开并自动定位到对应时刻。';
    }else if(open){open.remove();}
  }
  function canUseContent(task){return !!task&&task.status==='success'&&Array.isArray(task.segments)&&task.segments.length>0;}
  function statusText(task){if(!task)return '任务尚未加载，内容操作已禁用。';if(task.status==='success')return canUseContent(task)?'转录成功，可以生成摘要、章节并提问。':'任务成功但转录片段为空，内容操作已禁用。';if(task.status==='failed')return `转录失败：${task.error||'未提供错误详情'}`;if(task.status==='processing')return '正在处理转录，完成前内容操作已禁用。';return '任务已排队，完成前内容操作已禁用。';}
  function showPageError(message){const node=$('#page-error');node.textContent=message;node.hidden=false;}
  function clearPageError(){const node=$('#page-error');node.textContent='';node.hidden=true;}
  function summaryJobActive(job=state.summaryJob){return Boolean(job&&(job.status==='queued'||job.status==='running'));}
  function syncSummaryControls(){
    const enabled=canUseContent(state.task),active=summaryJobActive(),button=$('#generate-summary'),select=$('#summary-template'),label=button&&$('.button-label',button);
    if(button)button.disabled=!enabled||active;if(select)select.disabled=!enabled||active;
    if(label)label.textContent=active?(state.summaryJob.status==='queued'?'等待生成':'后台生成中'):'生成摘要';
  }
  function renderSummaryJob(job){
    state.summaryJob=job||null;const panel=$('#summary-job-panel');if(!panel)return;
    if(!job||job.status==='success'||Number(job.content_revision)!==Number(state.task&&state.task.content_revision)){panel.hidden=true;panel.removeAttribute('data-status');syncSummaryControls();return;}
    const active=summaryJobActive(job),failed=job.status==='failed',progress=Math.max(0,Math.min(100,Number(job.progress)||0));
    panel.hidden=false;panel.dataset.status=job.status;$('#summary-job-kicker').textContent=failed?'本次生成没有完成':active?'长视频后台分析':'AI 笔记生成';
    $('#summary-job-title').textContent=failed?'原有笔记未被覆盖':job.stage||'正在准备转录内容';
    $('#summary-job-percent').textContent=failed?'可继续':`${Math.round(progress)}%`;
    const bar=$('#summary-job-progress');bar.setAttribute('aria-valuenow',String(Math.round(progress)));bar.style.setProperty('--summary-progress',`${progress}%`);
    const done=Math.max(0,Number(job.completed_steps)||0),total=Math.max(1,Number(job.total_steps)||1),detail=$('#summary-job-detail');
    if(failed)detail.textContent=job.error||'生成没有完成。已成功的分段分析会保留，重试不会从头重复。';
    else if(total>1)detail.textContent=`已完成 ${Math.min(done,total)}/${total} 个步骤。可以离开或刷新页面，后台会继续处理。`;
    else detail.textContent='可以离开或刷新此页面，后台会继续处理。';
    $('#summary-job-retry').hidden=!failed;syncSummaryControls();
  }
  function scheduleSummaryPoll(){
    clearTimeout(state.summaryPollTimer);if(!summaryJobActive())return;
    state.summaryPollTimer=setTimeout(pollSummaryJob,1500);
  }
  async function pollSummaryJob(){
    if(!state.taskId||!summaryJobActive())return;const request=++state.summaryPollRequest,wasActive=summaryJobActive();
    try{
      const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/summary-job`,{silent401:true});if(request!==state.summaryPollRequest)return;
      const job=result.job||null;renderSummaryJob(job);
      if(wasActive&&job&&job.status==='success'){
        const fresh=await api(`/api/tasks/${encodeURIComponent(state.taskId)}`,{silent401:true});if(request!==state.summaryPollRequest)return;
        renderTask(fresh);renderSummaryJob(null);toast('AI 笔记已生成完成','success');return;
      }
      if(wasActive&&job&&job.status==='failed')toast('AI 笔记未完成；已保留可复用的分段分析','error');
    }catch(_){/* 网络短暂中断不改变后台任务真相，继续轮询 */}
    scheduleSummaryPoll();
  }
  async function refreshSummaryJob(){
    if(!state.taskId||!canUseContent(state.task)){renderSummaryJob(null);return;}
    try{const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/summary-job`,{silent401:true});renderSummaryJob(result.job||null);scheduleSummaryPoll();}
    catch(_){renderSummaryJob(null);}
  }
  function updateContentControls(task){const enabled=canUseContent(task);['#generate-summary','#generate-chapters','#summary-template','#question','#translate-btn','#translate-lang','#smart-para'].forEach(selector=>{const node=$(selector);if(node)node.disabled=!enabled;});$('button[type="submit"]',$('#ask-form')).disabled=!enabled;$('#ai-disabled-reason').textContent=enabled?'内容操作仅基于当前任务的转录片段。':statusText(task);
    // 分段模式从「文字胶囊」改成智能分段按钮右上角的小圆点:绿=AI 语义分段,灰=本地算法分段。
    const pm=$('#para-mode'),sp=$('#smart-para');
    if(pm){const hasSem=Boolean(task)&&Array.isArray(task.paragraphs)&&task.paragraphs.length>0;pm.hidden=!enabled;pm.textContent='';pm.classList.toggle('semantic',hasSem);
      if(sp)sp.title=hasSem?'智能分段 · 当前已是 AI 语义分段':'智能分段 · 当前是本地算法分段，点一下按话题重新分段';}
    syncSearchPlaceholder();syncSummaryControls();}

  function showTaskTitle(task){
    const title=(task&&task.title)||'未命名任务';
    document.title=`${title} · Video Transcriber`;$('#task-title').textContent=title;$('#task-title-edit').disabled=!task;
  }
  function openTaskTitleEditor(){
    if(!state.task||state.titleEdit)return;
    state.titleEdit={revision:Math.max(0,Number(state.task.title_revision)||0),draft:state.task.title||''};
    const input=$('#task-title-input');input.value=state.titleEdit.draft;input.removeAttribute('aria-invalid');input.disabled=false;
    $('#task-title-error').textContent='';$('#task-title').hidden=true;$('#task-title-edit').hidden=true;$('#task-title-form').hidden=false;
    input.focus();input.select();
  }
  function closeTaskTitleEditor(restoreFocus=true){
    if(!state.titleEdit)return;state.titleEdit=null;$('#task-title-form').hidden=true;$('#task-title').hidden=false;$('#task-title-edit').hidden=false;
    showTaskTitle(state.task);if(restoreFocus)$('#task-title-edit').focus();
  }
  async function saveTaskTitle(event){
    event.preventDefault();if(!state.task||!state.titleEdit)return;
    const form=$('#task-title-form'),input=$('#task-title-input'),title=input.value.replace(/\s+/g,' ').trim();
    if(!title){input.setAttribute('aria-invalid','true');$('#task-title-error').textContent='名称不能为空';toast('名称不能为空','error');input.focus();return;}
    if(title.length>180){input.setAttribute('aria-invalid','true');$('#task-title-error').textContent='名称不能超过 180 个字符';toast('名称不能超过 180 个字符','error');input.focus();return;}
    state.titleEdit.draft=title;input.disabled=true;$$('button',form).forEach(button=>{button.disabled=true;});
    try{
      const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({title,expected_title_revision:state.titleEdit.revision})});
      state.task={...state.task,title:result.title,title_revision:result.title_revision,title_user_edited:true,updated_at:result.updated_at};
      state.titleEdit=null;form.hidden=true;$('#task-title').hidden=false;$('#task-title-edit').hidden=false;showTaskTitle(state.task);toast('名称已保存','success');
    }catch(error){
      input.disabled=false;$$('button',form).forEach(button=>{button.disabled=false;});input.setAttribute('aria-invalid','true');$('#task-title-error').textContent=error.message;toast(error.message,'error');input.focus();input.select();
    }
  }
  function resetTaskContent(){clearTimeout(state.summaryPollTimer);state.summaryPollRequest+=1;state.summaryJob=null;state.task=null;state.titleEdit=null;$('#task-title-form').hidden=true;$('#task-title').hidden=false;$('#task-title-edit').hidden=false;$('#task-title-edit').disabled=true;state.activeSegment=-1;state.showTranslation=false;state.chatThreads=[];state.chatThreadId=null;state.chatContext=null;state.chatLoaded=false;state.chatListRequest+=1;state.chatThreadRequest+=1;if(notesEditorClose)notesEditorClose(true);renderSegments([]);invalidateSubtitles();renderChapters([]);renderMarkdown('');renderSummaryJob(null);invalidateMindmap('任务加载后可打开思维导图。');populateConversationSelect();updateConversationToolbar();renderChatEmpty();syncAskContext();syncTranslationToggle();const player=$('#player');player.pause();player.removeAttribute('src');player.load();player.hidden=true;xiaoeDestroy();clearTimeout(state.xiaoeRefreshTimer);state.xiaoeRefreshing=false;renderXiaoeBar();const psh=document.querySelector('.player-shell');biliDestroy(psh);douyinDestroy(psh);if(psh)delete psh.dataset.playerKey;$('#media-empty').hidden=false;updateContentControls(null);}
  function renderTask(task) {
    const sourceLabel=({youtube:'YouTube',bilibili:'Bilibili',douyin:'抖音',upload:'本地上传',recording:'录音'})[task.source_type]||'转录任务';
    const completionLabel=task.status==='success'?'已完成':task.status==='failed'?'失败':'处理中';
    const status=$('#task-status'),search=$('#transcript-search');
    state.task=task;state.showTranslation=Boolean(task.translation_visible)&&task.translation_lang===currentLang();if(!state.titleEdit)showTaskTitle(task);$('#task-meta').textContent=`${sourceLabel} · ${formatTime(task.duration||0)} · ${completionLabel}`;
    status.textContent=task.status==='success'?'连接正常':statusText(task);status.dataset.state=task.status;
    if(search)search.placeholder=`搜索 ${(task.segments||[]).length} 条转录`;
    renderSegments(task.segments||[]);invalidateSubtitles();if($('[data-left-tab="subtitles"][aria-selected="true"]'))ensureSubtitlesRendered();renderChapters(task.chapters||[]);renderMarkdown(task.summary_md||'');invalidateMindmap();if($('[data-right-tab="mindmap"][aria-selected="true"]'))ensureMindmapRendered();configurePlayer(task);renderXiaoeBar();updateContentControls(task);syncTranslationToggle();clearPageError();
  }
  function scheduleRefresh(task){
    clearTimeout(state.pollTimer);
    if(!task||(task.status!=='pending'&&task.status!=='processing'))return;
    state.pollTimer=setTimeout(async()=>{
      try{
        const fresh=await api(`/api/tasks/${encodeURIComponent(state.taskId)}`,{silent401:true});
        const changed=!state.task||fresh.title_revision!==state.task.title_revision||fresh.title!==state.task.title||fresh.status!==state.task.status||(fresh.segments||[]).length!==(state.task.segments||[]).length;
        if(changed)renderTask(fresh);else{state.task=fresh;$('#task-status').textContent=statusText(fresh);}
        scheduleRefresh(fresh);
      }catch(_){scheduleRefresh(task);}
    },3000);
  }
  async function loadTask(){resetTaskContent();clearPageError();$('#workspace').setAttribute('aria-busy','true');$('#fatal').hidden=true;if(!state.taskId){showFatal('URL 中缺少任务 ID。');return;}try{const task=await api(`/api/tasks/${encodeURIComponent(state.taskId)}`);renderTask(task);seekFromHash();$('#workspace').hidden=false;$('#workspace').setAttribute('aria-busy','false');scheduleRefresh(task);await refreshSummaryJob();}catch(error){resetTaskContent();showPageError(error.message);showFatal(error.message);return;}
    try{const health=await api('/api/health');const item=$('#export-obsidian');if(item&&health&&health.capabilities&&health.capabilities.obsidian_configured)item.hidden=false;}catch(_){/* health 拉不到不影响主功能 */}}
  function showFatal(message){state.task=null;$('#workspace').hidden=true;$('#fatal-message').textContent=message;$('#fatal').hidden=false;}
  async function generateContent(kind){
    if(!canUseContent(state.task)){showPageError(statusText(state.task));return;}
    const isChapters=kind==='chapters';
    if(!isChapters&&summaryJobActive())return;
    if(!isChapters&&state.task.summary_md&&state.task.summary_mode!=='local_fallback'&&!window.confirm('重新生成摘要会覆盖当前已保存(含你手动编辑过)的笔记正文。继续吗？'))return;
    const button=$(isChapters?'#generate-chapters':'#generate-summary'),label=isChapters?'生成章节':'生成摘要',buttonLabel=$('.button-label',button);
    button.disabled=true;if(buttonLabel)buttonLabel.textContent=isChapters?'生成中…':'正在提交…';else button.textContent='生成中…';clearPageError();
    try{
      const tpl=(($('#summary-template')||{}).value)||'general';
      const url=`/api/tasks/${encodeURIComponent(state.taskId)}/summary?template=${encodeURIComponent(tpl)}${isChapters?'&scope=chapters':''}`;
      const result=await api(url,{method:'POST',headers:await aiHeaders()});
      if(!isChapters&&result.job){renderSummaryJob(result.job);scheduleSummaryPoll();toast(result.created===false?'这个视频已在后台生成':'长视频已转入后台生成，可以离开或刷新页面','success');return;}
      state.task.chapters=result.chapters||[];applyDerivativeMeta(result);
      if(!isChapters){
        state.task.summary_md=result.summary_md||'';state.task.mindmap={};
        if(notesEditorClose)notesEditorClose();renderMarkdown(state.task.summary_md);hideStaleHint();
      }
      renderChapters(state.task.chapters);refreshMindmap();
      toast(isChapters?'章节已按时间顺序更新':'摘要已更新','success');
    }catch(error){if(isChapters)showPageError(error.message);else renderSummaryJob({id:'local-error',task_id:state.taskId,content_revision:Number(state.task.content_revision)||0,status:'failed',stage:'生成未完成',progress:0,completed_steps:0,total_steps:1,error:error.message});toast(error.message,'error');}
    finally{if(isChapters){button.disabled=!canUseContent(state.task);if(buttonLabel)buttonLabel.textContent=label;else button.textContent=label;}else syncSummaryControls();}
  }
  function formatConversationExpiry(thread){
    if(!thread)return '新对话会在最后一次交流 7 天后清理';
    if(conversationIsStale(thread))return '此对话基于旧字幕，仅可查看或导出；请新建对话继续提问';
    const seconds=Math.max(0,Number(thread.remaining_seconds)||0),hours=Math.ceil(seconds/3600);
    if(thread.expires_soon)return `即将在 ${Math.max(1,hours)} 小时后清理，请及时导出`;
    return `最后交流后自动续期 · 约 ${Math.max(1,Math.ceil(hours/24))} 天后清理`;
  }
  function activeConversationThread(){return state.chatThreads.find(item=>item.id===state.chatThreadId)||null;}
  function conversationIsStale(thread){return Boolean(thread&&(thread.stale||Number(thread.content_revision)!==Number(state.task&&state.task.content_revision)));}
  function updateConversationToolbar(thread=null){
    const stale=conversationIsStale(thread),expiry=$('#conversation-expiry'),exportButton=$('#conversation-export'),deleteButton=$('#conversation-delete'),input=$('#question'),send=$('.ask-send',$('#ask-form'));
    expiry.textContent=formatConversationExpiry(thread);expiry.classList.toggle('is-warning',Boolean(thread&&(thread.expires_soon||stale)));exportButton.disabled=!thread;deleteButton.disabled=!thread;
    const canAsk=canUseContent(state.task)&&!stale&&!state.chatBusy;if(input)input.disabled=!canAsk;if(send)send.disabled=!canAsk;
  }
  function renderChatEmpty(){
    const list=$('#answer-list');list.replaceChildren();list.classList.add('is-empty');list.scrollTop=0;const box=document.createElement('div');box.className='empty-ai chat-welcome';
    box.append(textNode('span','AI 老师','welcome-kicker'),textNode('h2','从理解视频，到形成你自己的判断'),textNode('p','我会围绕整条视频连续回答，引用可跳转的时间点，并在结论后追问 1-2 个问题，陪你想深一点。'));
    const prompts=document.createElement('div');prompts.className='starter-prompts';[
      '用 30 秒讲清这条视频的主线和最终结论',
      '视频里最重要的观点，分别用了什么证据支撑？',
      '如果我要把这条视频用到实际工作，第一步该做什么？',
    ].forEach(value=>{const button=textNode('button',value);button.type='button';button.onclick=()=>submitSuggestedQuestion(value);prompts.append(button);});box.append(prompts);list.append(box);
  }
  function appendChatTurn(message){
    const list=$('#answer-list'),turn=document.createElement('article');list.classList.remove('is-empty');turn.className=`chat-turn ${message.role}`;
    if(message.role==='user'){
      const bubble=textNode('div',message.content,'chat-question');turn.append(bubble);
    }else{
      const head=document.createElement('div');head.className='chat-answer-head';head.append(textNode('span','AI 老师'),textNode('span',message.pending?'正在阅读整条视频…':(message.mode==='local'?'转录检索':'基于视频转录')));turn.append(head);
      const body=document.createElement('div');body.className=`chat-answer-content${message.pending?' is-loading':''}`;
      if(message.pending){body.append(textNode('span','正在梳理结论、证据和下一步问题…'));}else renderMarkdownInto(body,message.content||'');turn.append(body);
      if(Array.isArray(message.followups)&&message.followups.length){const follow=document.createElement('div');follow.className='teacher-followups';follow.append(textNode('span','接着想一想','followup-label'));message.followups.slice(0,2).forEach(value=>{const button=textNode('button',value);button.type='button';button.onclick=()=>submitSuggestedQuestion(value);follow.append(button);});turn.append(follow);}
    }
    list.append(turn);return turn;
  }
  function renderConversationMessages(messages){
    const list=$('#answer-list');list.replaceChildren();if(!messages.length){renderChatEmpty();return;}
    list.classList.remove('is-empty');
    messages.forEach(message=>appendChatTurn(message));requestAnimationFrame(()=>{list.scrollTop=list.scrollHeight;});
  }
  function populateConversationSelect(){
    const select=$('#conversation-select');select.replaceChildren(new Option('开始一段新对话',''));
    state.chatThreads.forEach(thread=>{const label=`${thread.title}${thread.message_count?` · ${Math.ceil(thread.message_count/2)} 轮`:''}${conversationIsStale(thread)?' · 旧字幕':''}`;select.append(new Option(label,thread.id));});select.value=state.chatThreadId||'';
  }
  async function loadConversation(threadId){
    const request=++state.chatThreadRequest;
    state.chatThreadId=threadId||null;populateConversationSelect();
    if(!threadId){updateConversationToolbar();renderChatEmpty();return;}
    try{const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/conversations/${encodeURIComponent(threadId)}`);if(request!==state.chatThreadRequest||state.chatThreadId!==threadId)return;updateConversationToolbar(result.thread);renderConversationMessages(result.messages||[]);}catch(error){if(request!==state.chatThreadRequest||state.chatThreadId!==threadId)return;state.chatThreadId=null;populateConversationSelect();updateConversationToolbar();renderChatEmpty();toast(error.message,'error');}
  }
  async function loadConversations(preferredId=null){
    if(!state.taskId||!state.task)return;const request=++state.chatListRequest;try{const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/conversations`);if(request!==state.chatListRequest)return;state.chatThreads=result.items||[];state.chatLoaded=true;const requested=preferredId||state.chatThreadId;const next=state.chatThreads.some(item=>item.id===requested)?requested:(preferredId?null:(state.chatThreads[0]?.id||null));await loadConversation(next);}catch(error){if(request!==state.chatListRequest)return;state.chatLoaded=false;renderChatEmpty();toast(`对话记录读取失败：${error.message}`,'error');}
  }
  function submitSuggestedQuestion(value){const input=$('#question');input.value=value;input.focus();$('#ask-form').requestSubmit();}
  function newConversation(){loadConversation(null);state.chatContext=null;syncAskContext();$('#question').value='';$('#question').focus();}
  async function deleteConversation(){
    if(!state.chatThreadId)return;const deletingId=state.chatThreadId,thread=state.chatThreads.find(item=>item.id===deletingId);if(!window.confirm(`删除对话“${thread?.title||'当前对话'}”？删除后无法恢复。`))return;
    try{await api(`/api/tasks/${encodeURIComponent(state.taskId)}/conversations/${encodeURIComponent(deletingId)}`,{method:'DELETE'});const preferred=state.chatThreadId===deletingId?null:state.chatThreadId;toast('对话已删除','success');await loadConversations(preferred);}catch(error){toast(error.message,'error');}
  }
  function exportConversation(){if(!state.chatThreadId)return;const link=document.createElement('a');link.href=`/api/tasks/${encodeURIComponent(state.taskId)}/conversations/${encodeURIComponent(state.chatThreadId)}/export`;link.download='';document.body.append(link);link.click();link.remove();toast('正在导出对话 Markdown，可直接放入 Obsidian','success');}
  function syncAskContext(){const chip=$('#ask-context');if(!state.chatContext){chip.hidden=true;return;}chip.hidden=false;$('span',chip).textContent=`正在追问：${state.chatContext.label} · ${formatTime(state.chatContext.time)}`;}
  function openAskForNode(node){
    activateTabWithTransition($('#tab-ask'),'[data-right-tab]','right');state.chatContext={label:node.label,time:node.time};syncAskContext();const input=$('#question');input.value=`关于「${node.label}」，它在整条视频的论证里起什么作用？`;input.focus();
  }
  async function askQuestion(event){
    event.preventDefault();if(state.chatBusy)return;if(!canUseContent(state.task)){showPageError(statusText(state.task));return;}if(conversationIsStale(activeConversationThread())){toast('这段对话基于旧字幕，请先新建对话再继续提问','error');return;}const input=$('#question'),question=input.value.trim(),button=$('.ask-send',$('#ask-form'));if(!question)return;
    state.chatBusy=true;button.disabled=true;input.disabled=true;clearPageError();const list=$('#answer-list');if($('.empty-ai',list))list.replaceChildren();appendChatTurn({role:'user',content:question});const pending=appendChatTurn({role:'assistant',pending:true});requestAnimationFrame(()=>scrollElementIntoView(pending,{block:'nearest',smooth:false}));
    try{
      const payload={question};if(state.chatThreadId)payload.thread_id=state.chatThreadId;if(state.chatContext){payload.focus_time=state.chatContext.time;payload.focus_label=state.chatContext.label;}
      const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/questions`,{method:'POST',headers:{'Content-Type':'application/json',...(await aiHeaders())},body:JSON.stringify(payload)});
      if(result.mode==='local')toast('AI 暂不可用，本次已使用转录检索回答','info');
      input.value='';state.chatContext=null;syncAskContext();await loadConversations(result.thread.id);
    }catch(error){pending.remove();showPageError(error.message);toast(error.message,'error');}
    finally{state.chatBusy=false;updateConversationToolbar(activeConversationThread());}
  }
  function syncTranslationToggle(){const tg=$('#toggle-translation');if(!tg)return;const has=state.task&&state.task.translation_lang===currentLang()&&Array.isArray(state.task.translations)&&state.task.translations.some(Boolean);tg.hidden=!has;const label=state.showTranslation?'隐藏译文':'显示译文';const span=$('span',tg);if(span)span.textContent=label;else tg.textContent=label;}
  async function setTranslationVisibility(visible){
    const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/translation-visibility`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({translation_visible:Boolean(visible)})});
    state.showTranslation=Boolean(result.translation_visible);
    if(state.task)state.task.translation_visible=state.showTranslation;
  }
  async function toggleTranslation(){if($('#segments .edit-box')){toast('请先保存或取消正在编辑的片段','error');return;}const toggle=$('#toggle-translation');if(toggle)toggle.disabled=true;try{await setTranslationVisibility(!state.showTranslation);if(state.task)renderSegments(state.task.segments||[]);syncTranslationToggle();}catch(error){toast(error.message,'error');}finally{if(toggle)toggle.disabled=false;}}
  /* ---------- 翻译目标语言(0.12.5) ----------
     后端 /translate 现在收 target_lang;这里存住上次选择,点地球图标就用它直接翻。 */
  function currentLang() { return readPreference(LANG_KEY, 'zh') || 'zh'; }
  function langLabel(code) { const found = LANGS.find((item) => item.code === code); return found ? found.label : code; }
  // 按钮上直接印目标语言,不用悬停看 title 也知道点下去会翻成什么
  const LANG_BADGE = { zh: '中', 'zh-Hant': '繁', en: 'EN', ja: '日', ko: '한' };
  function langBadge(code) { return LANG_BADGE[code] || String(code || '').slice(0, 2).toUpperCase(); }
  function syncTranslateButton() {
    const btn = $('#translate-btn'); if (!btn) return;
    const code = currentLang(), label = langLabel(code);
    btn.title = `翻译成${label}（点右侧箭头换语言）`; btn.setAttribute('aria-label', `翻译成${label}`);
    const badge = $('#translate-badge'); if (badge) badge.textContent = langBadge(code);
  }
  function buildLangMenu() {
    const menu = $('#translate-menu'); if (!menu) return;
    const cur = currentLang(); menu.replaceChildren();
    const known = LANGS.some((item) => item.code === cur);
    const rows = known ? LANGS : [...LANGS, { code: cur, label: cur }];
    rows.forEach((item) => {
      const button = document.createElement('button'); button.type = 'button';
      button.setAttribute('role', 'menuitemradio'); button.setAttribute('aria-checked', String(item.code === cur));
      button.dataset.lang = item.code;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', '#icon-check'); svg.append(use);
      button.append(textNode('span', item.label), svg); menu.append(button);
    });
    const custom = document.createElement('button'); custom.type = 'button'; custom.setAttribute('role', 'menuitem');
    custom.dataset.lang = '__custom__'; custom.append(textNode('span', '自定义语言…')); menu.append(custom);
    syncTranslateButton();
  }
  async function translateAll(){
    if(!canUseContent(state.task)){showPageError(statusText(state.task));return;}
    const total=(state.task.segments||[]).length,BATCH=16,btn=$('#translate-btn'),prog=$('#translate-progress');
    if(!total)return;
    const lang=currentLang(),label=langLabel(lang),langButton=$('#translate-lang');
    const generation=(globalThis.crypto&&crypto.randomUUID)?crypto.randomUUID():`${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    let generationStarted=false;
    let receivedTranslation=false;
    // 注意:按钮里现在是 <svg>,绝不能再用 textContent 存取文案,否则图标会被整个冲掉。
    btn.disabled=true;if(langButton)langButton.disabled=true;btn.classList.add('is-busy');clearPageError();closeMenus();
    if(!Array.isArray(state.task.translations))state.task.translations=[];
    // A cache belongs to exactly one target language.  Never let, for example, the English
    // values satisfy the "already translated" check after the user selects Japanese.
    let cacheMatchesLanguage=state.task.translation_lang===lang;
    if(cacheMatchesLanguage)while(state.task.translations.length<total)state.task.translations.push('');
    try{
      for(let start=0;start<total;start+=BATCH){
        const slice=cacheMatchesLanguage?state.task.translations.slice(start,start+BATCH):[];
        if(slice.length&&slice.every(Boolean)){if(prog)prog.textContent=`已翻译 ${Math.min(start+BATCH,total)}/${total}`;continue;}
        const res=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/translate`,{method:'POST',headers:{'Content-Type':'application/json',...(await aiHeaders())},body:JSON.stringify({start,count:BATCH,target_lang:lang,translation_generation:generation,begin_translation:!generationStarted})});
        if(res.skipped){
          if(prog)prog.textContent='';
          toast(`转录内容已是${langLabel(res.target||lang)}，未调用翻译模型`,'success');
          return;
        }
        generationStarted=true;
        if(!cacheMatchesLanguage){state.task.translations=Array(total).fill('');cacheMatchesLanguage=true;}
        (res.translations||[]).forEach((t,i)=>{state.task.translations[start+i]=t;});
        state.task.translation_lang=res.target||lang;
        state.task.translation_generation=res.translation_generation||generation;
        // Only a real translation response changes the persisted display preference.
        // A same-language skip must leave the user's previous hide/show choice intact.
        if(!receivedTranslation&&(res.translations||[]).some((text)=>String(text||'').trim())){
          receivedTranslation=true;
          if(!state.showTranslation)await setTranslationVisibility(true);
        }
        if(!$('#segments .edit-box'))renderSegments(state.task.segments||[]);
        if(prog)prog.textContent=`翻译成${label}… ${Math.min(start+BATCH,total)}/${total}`;
        if(res.done)break;
      }
      if(prog)prog.textContent='';syncTranslationToggle();toast(`已翻译成${label}，逐段对照`,'success');
    }catch(error){if(prog)prog.textContent='';showPageError(error.message);toast(error.message,'error');}
    finally{btn.disabled=!canUseContent(state.task);if(langButton)langButton.disabled=!canUseContent(state.task);btn.classList.remove('is-busy');}
  }
  async function smartParagraphs(){
    if(!canUseContent(state.task)){showPageError(statusText(state.task));return;}
    const btn=$('#smart-para');btn.disabled=true;btn.classList.add('is-busy');clearPageError();
    try{
      const res=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/paragraphs`,{method:'POST',headers:await aiHeaders()});
      state.task.paragraphs=res.paragraphs||[];
      updateContentControls(state.task);
      if(!$('#segments .edit-box'))renderSegments(state.task.segments||[]);
      toast(`已按语义分成 ${res.count} 段`,'success');
    }catch(error){showPageError(error.message);toast(error.message,'error');}
    finally{btn.disabled=!canUseContent(state.task);btn.classList.remove('is-busy');}
  }
  async function saveToObsidian(){closeMenus();try{const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/obsidian`,{method:'POST'});toast(`已存入 Obsidian：${result.note_path}`,'success');}catch(error){toast(error.message,'error');}}
  function downloadExport(format){if(format==='obsidian'){saveToObsidian();return;}const link=document.createElement('a');link.href=`/api/tasks/${encodeURIComponent(state.taskId)}/export/${format}`;link.download='';document.body.append(link);link.click();link.remove();closeMenus();toast(`正在导出 ${format.toUpperCase()}`,'success');}
  function closeMenus(except=null){$$('.menu').forEach(menu=>{if(menu===except)return;menu.hidden=true;const wrap=menu.closest('.menu-wrap');if(wrap)$$('[aria-haspopup="menu"]',wrap).forEach(button=>button.setAttribute('aria-expanded','false'));});}
  function toggleMenu(button,menu){const opening=menu.hidden;closeMenus(menu);menu.hidden=!opening;button.setAttribute('aria-expanded',String(opening));}

  function setFocusMode(enabled, persist = true) {
    document.body.classList.toggle('vt-focus-mode', enabled);
    if (enabled) setMobilePane('ai');
    const button = $('#focus-mode'); if (!button) return;
    button.setAttribute('aria-pressed', String(enabled));
    const label = $('.focus-mode-label', button); if (label) label.textContent = enabled ? '退出专注' : '专注模式';
    if (persist) writePreference(FOCUS_KEY, enabled ? '1' : '0');
  }
  function setMobilePane(next, { top = false } = {}) {
    if (!['transcript', 'ai'].includes(next)) return;
    const workspace = $('#workspace');
    if (workspace && window.innerWidth <= 820) mobilePaneScroll[mobilePane] = workspace.scrollTop;
    mobilePane = next;
    document.body.classList.toggle('mobile-pane-ai', next === 'ai');
    $$('[data-mobile-pane]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.mobilePane === next)));
    if (workspace && window.innerWidth <= 820) {
      const target = top ? 0 : mobilePaneScroll[next];
      // 显隐两个高度不同的工作区会触发滚动范围重算。先同步恢复，再在布局稳定后
      // 校正一次，避免转录与 AI 共用并互相覆盖阅读位置。
      const restore = () => { workspace.scrollTop = target; };
      restore();
      window.setTimeout(restore, 40);
    }
  }
  // 折叠用 CSS 把 .player-shell 高度收到 0,而不是 display:none —— iframe 元素还在文档里,
  // YouTube 播放器不会被卸载重载,展开时不用重新起播。
  function setPlayerCollapsed(collapsed, persist = true) {
    document.body.classList.toggle('player-collapsed', collapsed);
    const button = $('#toggle-player');
    if (button) {
      button.setAttribute('aria-pressed', String(collapsed));
      button.setAttribute('aria-label', collapsed ? '展开视频' : '收起视频');
      button.title = collapsed ? '展开视频' : '收起视频，把空间让给转录';
      const use = $('use', button); if (use) use.setAttribute('href', collapsed ? '#icon-screen-expand' : '#icon-screen-collapse');
    }
    if (persist) writePreference(PLAYER_COLLAPSED_KEY, collapsed ? '1' : '0');
  }
  function setPaneSize(percent, persist = true) {
    const value = Math.max(32, Math.min(58, Number(percent) || 43));
    document.documentElement.style.setProperty('--left-pane-size', `${value}%`);
    const divider = $('#workspace-divider'); if (divider) divider.setAttribute('aria-valuenow', String(Math.round(value)));
    if (persist) writePreference(PANE_SIZE_KEY, String(value));
  }
  function installDivider() {
    const divider = $('#workspace-divider'), workspace = $('#workspace'); if (!divider || !workspace) return;
    let dragging = false;
    const move = (event) => {
      if (!dragging) return;
      const rect = workspace.getBoundingClientRect(); if (!rect.width) return;
      setPaneSize((event.clientX - rect.left) / rect.width * 100, false);
    };
    const finish = (event) => {
      if (!dragging) return; dragging = false; document.body.classList.remove('is-resizing');
      try { divider.releasePointerCapture(event.pointerId); } catch (_) { /* 指针可能已释放 */ }
      const raw = getComputedStyle(document.documentElement).getPropertyValue('--left-pane-size'); setPaneSize(parseFloat(raw));
    };
    divider.addEventListener('pointerdown', (event) => { if (window.innerWidth <= 820) return; dragging = true; document.body.classList.add('is-resizing'); divider.setPointerCapture(event.pointerId); move(event); });
    divider.addEventListener('pointermove', move); divider.addEventListener('pointerup', finish); divider.addEventListener('pointercancel', finish);
    divider.addEventListener('keydown', (event) => {
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation(); const current = Number(divider.getAttribute('aria-valuenow')) || 43;
      setPaneSize(event.key === 'Home' ? 32 : event.key === 'End' ? 58 : current + (event.key === 'ArrowRight' ? 2 : -2));
    });
  }

  /* Pointer-aware optical chrome.  The effect only updates two custom properties
     on the large shells, so the reading surfaces themselves never receive blur or
     per-row listeners.  Reduced-motion users keep the static glass edge. */
  function installOpticalChrome() {
    if (REDUCED_MOTION.matches) return;
    const shells = [$('.topbar'), $('#workspace')].filter(Boolean);
    shells.forEach((shell) => {
      let frame = 0, nextEvent = null;
      const paint = () => {
        frame = 0;
        if (!nextEvent) return;
        const rect = shell.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = Math.max(0, Math.min(100, (nextEvent.clientX - rect.left) / rect.width * 100));
        const y = Math.max(0, Math.min(100, (nextEvent.clientY - rect.top) / rect.height * 100));
        shell.style.setProperty('--glass-x', `${x.toFixed(2)}%`);
        shell.style.setProperty('--glass-y', `${y.toFixed(2)}%`);
        shell.dataset.opticHover = '';
        // The page field is intentionally just two numbers. CSS can move the
        // environmental highlight without touching any transcript or note row.
        document.documentElement.style.setProperty('--vt-scene-x', `${Math.max(0, Math.min(100, nextEvent.clientX / window.innerWidth * 100)).toFixed(2)}%`);
        document.documentElement.style.setProperty('--vt-scene-y', `${Math.max(0, Math.min(100, nextEvent.clientY / window.innerHeight * 100)).toFixed(2)}%`);
      };
      const queuePaint = (event) => {
        if (event.pointerType === 'touch') return;
        nextEvent = event;
        if (!frame) frame = requestAnimationFrame(paint);
      };
      shell.addEventListener('pointerenter', queuePaint, { passive: true });
      shell.addEventListener('pointermove', queuePaint, { passive: true });
      shell.addEventListener('pointerleave', () => {
        nextEvent = null;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        shell.removeAttribute('data-optic-hover');
      });
    });
    const divider = $('#workspace-divider');
    if (divider) divider.addEventListener('pointermove', (event) => {
      const rect = divider.getBoundingClientRect();
      if (rect.height) divider.style.setProperty('--divider-y', `${Math.max(0, Math.min(rect.height, event.clientY - rect.top)).toFixed(1)}px`);
    });
  }

  installTabs('[data-left-tab]','left');installTabs('[data-right-tab]','right');
  $('#generate-summary').addEventListener('click',()=>generateContent('summary'));$('#summary-job-retry').addEventListener('click',()=>generateContent('summary'));$('#generate-chapters').addEventListener('click',()=>generateContent('chapters'));$('#ask-form').addEventListener('submit',askQuestion);
  const on=(selector,event,handler)=>{const node=$(selector);if(node)node.addEventListener(event,handler);};
  on('#question','keydown',event=>{if(event.isComposing||event.keyCode===229)return;if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();$('#ask-form').requestSubmit();}});
  on('#task-title-edit','click',openTaskTitleEditor);
  on('#task-title-form','submit',saveTaskTitle);
  on('#task-title-cancel','click',()=>closeTaskTitleEditor(true));
  on('#task-title-input','input',event=>{if(state.titleEdit)state.titleEdit.draft=event.currentTarget.value;event.currentTarget.removeAttribute('aria-invalid');$('#task-title-error').textContent='';});
  on('#task-title-input','keydown',event=>{if(event.isComposing||event.keyCode===229)return;if(event.key==='Escape'){event.preventDefault();closeTaskTitleEditor(true);}});
  on('#conversation-select','change',event=>loadConversation(event.currentTarget.value||null));
  on('#conversation-new','click',newConversation);
  on('#conversation-delete','click',deleteConversation);
  on('#conversation-export','click',exportConversation);
  on('#ask-context','click',event=>{if(!event.target.closest('button'))return;state.chatContext=null;syncAskContext();});
  on('#mindmap-zoom-out','click',()=>zoomMindmap(.9));
  on('#mindmap-zoom-in','click',()=>zoomMindmap(1.11));
  on('#mindmap-fit','click',fitMindmap);
  on('#mindmap-auto-layout','click',autoLayoutMindmap);
  on('#mindmap-minimap-toggle','click',()=>setMindmapMinimap(!state.mindmap.miniVisible));
  on('#mindmap-toggle-all','click',()=>mmFoldAll(state.mindmap.collapsed.size===0));
  on('#mindmap-fullscreen','click',()=>setMindmapFullscreen(!state.mindmap.fullscreen));
  on('#mindmap-view-full','click',()=>setMindmapView('full'));
  on('#mindmap-view-titles','click',()=>setMindmapView('titles'));
  on('#mindmap-detail-close','click',()=>{$('#mindmap-detail').hidden=true;state.mindmap.selected=null;$$('.mm-card').forEach(node=>node.classList.remove('is-selected'));});
  on('#mindmap-seek','click',()=>{const node=state.mindmap.selected;if(node)jumpMindmapToVideo(node);});
  on('#mindmap-ask','click',()=>{const node=state.mindmap.selected;if(node)openAskForNode(node);});
  installMindmapGestures();
  on('#edit-notes','click',openNotesEditor);
  on('#smart-para','click',smartParagraphs);
  on('#translate-btn','click',translateAll);
  on('#toggle-translation','click',()=>{toggleTranslation();closeMenus();});
  // 搜索:debounce 140ms;组字期间不搜(中文输入法);Enter 下一处 / Shift+Enter 上一处
  // Esc 分两级:有内容先清空(留在搜索态),已经空了才退回浏览态 —— 免得手一抖整条就没了
  on('#transcript-search','input',scheduleSearch);
  on('#transcript-search','compositionstart',()=>{search.composing=true;});
  on('#transcript-search','compositionend',()=>{search.composing=false;scheduleSearch();});
  on('#transcript-search','keydown',event=>{
    if(event.isComposing||event.keyCode===229)return;
    if(event.key==='Enter'){event.preventDefault();clearTimeout(search.timer);if(!search.hits.length){runSearch();return;}gotoHit(search.index+(event.shiftKey?-1:1));}
    else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(event.currentTarget.value)clearSearch();else closeSearch();}
  });
  on('#search-toggle','click',openSearch);
  on('#search-back','click',closeSearch);
  on('#search-prev','click',()=>gotoHit(search.index-1));
  on('#search-next','click',()=>gotoHit(search.index+1));
  on('#search-clear','click',clearSearch);
  // ⌘F / Ctrl+F 唤起页内搜索。0.12.5 没绑,按下去走的是浏览器原生查找,
  // 而原生查找找不到虚拟滚动外的内容,也不认识我们的命中计数。
  document.addEventListener('keydown',event=>{
    if(!(event.metaKey||event.ctrlKey)||event.altKey)return;
    if(event.key!=='f'&&event.key!=='F')return;
    if(!$('#transcript-commandbar'))return;
    event.preventDefault();openSearch();
  });
  on('#toggle-player','click',()=>setPlayerCollapsed(!document.body.classList.contains('player-collapsed')));
  on('#translate-lang','click',event=>{event.stopPropagation();toggleMenu(event.currentTarget,$('#translate-menu'));});
  on('#transcript-more','click',event=>{event.stopPropagation();toggleMenu(event.currentTarget,$('#transcript-more-menu'));});
  on('#translate-menu','click',event=>{
    const button=event.target.closest('[data-lang]');if(!button)return;
    let code=button.dataset.lang;
    if(code==='__custom__'){const typed=(window.prompt('翻译成哪种语言？直接写语言名，例如：法语 / Español / 粤语','')||'').trim();if(!typed){closeMenus();return;}code=typed.slice(0,24);}
    writePreference(LANG_KEY,code);
    if(state.task){
      // 切换目标语言立即停止展示旧语言缓存；若切回同一缓存语言，则只按原有
      // translation_visible 偏好恢复，不把“有缓存”误当成“用户想展开”。
      state.showTranslation=Boolean(state.task.translation_visible)&&state.task.translation_lang===code;
      if(!$('#segments .edit-box'))renderSegments(state.task.segments||[]);
      syncTranslationToggle();
    }
    buildLangMenu();closeMenus();toast(`翻译语言已设为「${langLabel(code)}」，点地球图标开始翻译`,'success');
  });
  on('#filter-matches','click',()=>{
    search.filter=!search.filter;
    const button=$('#filter-matches');if(button)button.setAttribute('aria-pressed',String(search.filter));
    updateSearchUI();closeMenus();
    toast(search.filter?'已切到「仅显示命中段落」':'已恢复显示全部段落','success');
  });
  on('#copy-transcript','click',()=>{
    const segments=(state.task&&state.task.segments)||[];closeMenus();
    if(!segments.length){toast('没有可复制的转录','error');return;}
    copyText(segments.map(item=>item.text).join(' '),'转录全文');
  });
  on('#focus-mode','click',()=>setFocusMode(!document.body.classList.contains('vt-focus-mode')));
  $$('[data-mobile-pane]').forEach(button=>button.addEventListener('click',()=>setMobilePane(button.dataset.mobilePane)));
  on('#copy-notes','click',()=>{const md=state.task&&state.task.summary_md;if(!md){toast('没有可复制的笔记','error');return;}copyText(md,'笔记');});
  $('#export-button').addEventListener('click',event=>{event.stopPropagation();toggleMenu(event.currentTarget,$('#export-menu'));});
  $('#share-button').addEventListener('click',event=>{event.stopPropagation();toggleMenu(event.currentTarget,$('#share-menu'));});
  $('#export-menu').addEventListener('click',event=>{const button=event.target.closest('[data-export]');if(button)downloadExport(button.dataset.export);});
  $('#share-menu').addEventListener('click',event=>{const button=event.target.closest('[data-share]');if(!button)return;if(button.dataset.share==='copy')copyText(location.href,'链接');else if(button.dataset.share==='native'&&navigator.share)navigator.share({title:document.title,url:location.href}).catch(()=>{});else copyText(location.href,'链接');closeMenus();});
  $$('.menu').forEach(menu=>menu.addEventListener('click',event=>event.stopPropagation()));document.addEventListener('click',()=>closeMenus());
  document.addEventListener('keydown',event=>{if(event.key==='Escape'){closeMenus();if(state.mindmap.editSession){event.preventDefault();cancelMindmapEdit();return;}if(state.mindmap.fullscreen){event.preventDefault();setMindmapFullscreen(false);return;}}const tag=document.activeElement?.tagName;if(['INPUT','TEXTAREA','SELECT','BUTTON'].includes(tag))return;const player=$('#player');if(!player.getAttribute('src'))return;if(event.key===' '){event.preventDefault();player.paused?player.play():player.pause();}if(event.key==='ArrowLeft'){event.preventDefault();player.currentTime=Math.max(0,player.currentTime-5);}if(event.key==='ArrowRight'){event.preventDefault();player.currentTime=Math.min(player.duration||Infinity,player.currentTime+5);}});
  async function boot(){
    try{const me=await api('/api/me',{silent401:true});state.userId=me&&me.id?String(me.id):null;}catch(_){/* api() 已处理登录失效；任务 id 仍提供隔离兜底 */}
    discardLegacyPreferences();
    setPaneSize(Number(readPreference(PANE_SIZE_KEY,'43'))||43,false);
    setFocusMode(readPreference(FOCUS_KEY,'0')==='1',false);
    setPlayerCollapsed(readPreference(PLAYER_COLLAPSED_KEY,'0')==='1',false);
    $('#xiaoe-refresh')?.addEventListener('click',requestXiaoeRefresh);
    $('#xiaoe-silent-refresh')?.addEventListener('change',event=>{
      try{localStorage.setItem(XIAOE_SILENT_KEY,event.target.checked?'1':'0');}catch(_){/* 无痕模式下只影响本次。 */}
      renderXiaoeBar();
    });
    buildLangMenu();updateSearchUI();installDivider();loadTask();window.postMessage({source:XIAOE_PLAYBACK_SOURCE,type:'VT_XIAOE_PLAYBACK_REQUEST',taskId:state.taskId},location.origin);
  }
  boot();
})();
