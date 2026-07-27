(() => {
  'use strict';
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const state = { task: null, taskId: decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || ''), activeSegment: -1, showTranslation: true };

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

  function activateTab(button, groupSelector, dataName) {
    const tabs = $$(groupSelector); tabs.forEach(tab => { const active = tab === button; tab.setAttribute('aria-selected', String(active)); tab.tabIndex = active ? 0 : -1; const panel = $(`#panel-${tab.dataset[dataName + 'Tab']}`); if (panel) panel.hidden = !active; });
  }
  function installTabs(selector, dataName) {
    $$(selector).forEach(button => { button.addEventListener('click', () => activateTab(button, selector, dataName)); button.addEventListener('keydown', event => { if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return; event.preventDefault(); const tabs = $$(selector), current = tabs.indexOf(button); let next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length; tabs[next].focus(); activateTab(tabs[next], selector, dataName); }); });
  }
  function originLink(seconds) {
    // 原站深链:B站/YouTube 带 t= 定位;抖音无定位参数,退回原链接。普通超链接,非 iframe。
    const t = state.task; if (!t || !t.source || !['bilibili', 'youtube', 'douyin'].includes(t.source_type)) return null;
    if (seconds == null) return t.source;
    const s = Math.max(0, Math.floor(Number(seconds) || 0)), sep = t.source.includes('?') ? '&' : '?';
    if (t.source_type === 'bilibili') return `${t.source}${sep}t=${s}`;
    if (t.source_type === 'youtube') return `${t.source}${sep}t=${s}s`;
    return t.source;
  }
  function bvidOf(source) { const m = /\/video\/(BV[0-9A-Za-z]+)/.exec(source || ''); return m ? m[1] : null; }
  function biliEmbed(bvid, seconds, autoplay) {
    const t = Math.max(0, Math.floor(Number(seconds) || 0));
    return `https://player.bilibili.com/player.html?bvid=${bvid}&page=1&danmaku=0&autoplay=${autoplay ? 1 : 0}&high_quality=1${t ? `&t=${t}` : ''}`;
  }
  function seek(seconds, index = -1) {
    const player = $('#player');
    if (!player.getAttribute('src')) {
      // B站零存储任务:页内 iframe 用原站播放器,点时间戳=带 t= 重载定位(约 1 秒缓冲)
      const frame = document.querySelector('.bili-frame');
      const bvid = state.task && state.task.source_type === 'bilibili' ? bvidOf(state.task.source) : null;
      if (frame && bvid) { frame.src = biliEmbed(bvid, seconds, true); state.activeSegment = index; highlightSegment(); return; }
      // 其余无本地媒体的平台任务:深链跳原站定位;复用同名标签页避免开一堆新页
      const url = originLink(seconds);
      if (url) { const w = window.open(url, 'vt-origin'); if (w) w.focus(); state.activeSegment = index; highlightSegment(); return; }
      toast('此任务没有可播放媒体，无法跳转', 'error'); return;
    }
    player.currentTime = Math.max(0, Number(seconds) || 0); state.activeSegment = index; highlightSegment(); player.play().catch(() => {});
  }
  function highlightSegment() {
    let activeEl = null;
    $$('#segments .sent').forEach((el) => { const on = Number(el.dataset.index) === state.activeSegment; el.classList.toggle('active', on); if (on) activeEl = el; });
    $$('#segments .para').forEach((p) => p.classList.toggle('active', Boolean(p.querySelector('.sent.active'))));
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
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
  function renderSegments(segments) {
    const root = $('#segments'); root.replaceChildren(); $('#segment-count').textContent = segments.length;
    if (!segments.length) { root.append(textNode('div', '没有真实转录片段。请上传包含清晰语音的媒体并等待转录成功。', 'empty-copy')); return; }
    groupSegments(segments).forEach((para) => {
      const article = document.createElement('article'); article.className = 'para';
      const time = textNode('button', formatTime(para.start), 'timestamp'); time.type = 'button'; time.ariaLabel = `跳转到 ${formatTime(para.start)}`; time.onclick = () => seek(para.start, para.items[0].index);
      const text = document.createElement('p'); text.className = 'para-text';
      para.items.forEach(({ segment, index }) => {
        const sent = textNode('span', `${segment.text} `, 'sent'); sent.dataset.index = String(index); sent.title = '单击跳转 · 双击编辑';
        sent.onclick = () => seek(segment.start, index);
        sent.ondblclick = (event) => { event.preventDefault(); openEditor(index, article); };
        text.append(sent);
      });
      article.append(time, text);
      if (state.task && state.showTranslation && Array.isArray(state.task.translations)) {
        const zh = para.items.map(({ index }) => state.task.translations[index]).filter(Boolean).join(' ');
        if (zh) article.append(textNode('p', zh, 'segment-zh'));
      }
      const tools = document.createElement('div'); tools.className = 'segment-tools';
      const copy = textNode('button', '复制本段'); copy.type = 'button'; copy.onclick = () => copyText(para.items.map(({ segment }) => segment.text).join(' '), '段落');
      tools.append(copy); article.append(tools);
      root.append(article);
    });
  }
  function openEditor(index, container) {
    if ($('.edit-box', container)) return; const segment = state.task.segments[index];
    const box = document.createElement('div'); box.className = 'edit-box'; const input = document.createElement('textarea'); input.value = segment.text; input.rows = 3; input.maxLength = 5000;
    const actions = document.createElement('div'); actions.className = 'edit-actions'; const save = textNode('button','保存','button primary'); save.type = 'button'; const cancel = textNode('button','取消','button ghost'); cancel.type = 'button'; actions.append(save,cancel); box.append(input,actions); container.append(box); input.focus(); input.select();
    const close = (force = false) => { if (!force && input.value !== segment.text && !window.confirm('片段有未保存的修改，确定放弃吗？')) return; box.remove(); };
    cancel.onclick = () => close(); input.addEventListener('keydown', event => { if (event.isComposing || event.keyCode === 229) return; if (event.key === 'Escape') close(); if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') save.click(); });
    save.onclick = async () => { const text = input.value.trim(); if (!text) { toast('片段文本不能为空','error'); return; } save.disabled = true; try { const result = await api(`/api/tasks/${encodeURIComponent(state.taskId)}/segments/${index}`, {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({text})}); state.task.segments[index] = result.segment; if (Array.isArray(state.task.translations) && index < state.task.translations.length) state.task.translations[index] = ''; close(true); renderSegments(state.task.segments); renderSubtitles(state.task.segments); showStaleHint(); toast('片段已保存','success'); } catch(error) { toast(error.message,'error'); save.disabled = false; } };
  }
  function renderSubtitles(segments) {
    const root = $('#subtitles'); root.replaceChildren(); if (!segments.length) { root.append(textNode('div','没有可展示的字幕。','empty-copy')); return; }
    segments.forEach((segment,index) => { const row = document.createElement('div'); row.className='subtitle-row'; const time=textNode('button',formatTime(segment.start)); time.type='button'; time.onclick=()=>seek(segment.start,index); row.append(time,textNode('span',segment.text)); root.append(row); });
  }
  function renderChapters(chapters) {
    const root=$('#chapters'); root.replaceChildren(); if(!chapters.length){root.append(textNode('div','后端尚未为此任务生成章节。','empty-copy'));return;}
    [...chapters].sort((a,b)=>Number(a.start||0)-Number(b.start||0)).forEach(chapter=>{const card=document.createElement('article');card.className='chapter';const button=textNode('button',`${formatTime(chapter.start)} · ${chapter.title||'未命名章节'}`);button.type='button';button.onclick=()=>seek(chapter.start);card.append(button);if(chapter.summary)card.append(textNode('p',chapter.summary));root.append(card);});
  }
  function appendWithTimestamps(parent, text){
    // 把笔记/答案里的 [HH:MM:SS] 或 [mm:ss] 渲染成可点时间戳,点了跳到视频对应时刻
    const re=/\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g; let last=0, m;
    while((m=re.exec(text))){
      if(m.index>last) parent.append(document.createTextNode(text.slice(last,m.index)));
      const secs=m[1].split(':').reduce((acc,v)=>acc*60+Number(v),0);
      const btn=document.createElement('button'); btn.type='button'; btn.className='ts-link';
      btn.textContent=formatTime(secs); btn.ariaLabel=`跳转到 ${formatTime(secs)}`; btn.onclick=()=>seek(secs);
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
  function renderMarkdown(markdown) {
    const root=$('#notes'); root.replaceChildren(); root.classList.toggle('empty-copy',!markdown); if(!markdown){root.append(textNode('p','此任务没有已保存的 AI 笔记。生成操作会调用真实后端能力。'));return;}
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
  function aiHeaders(){return window.VTAI?window.VTAI.headers():{};}
  function showStaleHint(){const hint=$('#notes-stale-hint');if(hint&&state.task&&state.task.summary_md)hint.hidden=false;}
  function hideStaleHint(){const hint=$('#notes-stale-hint');if(hint)hint.hidden=true;}
  let notesEditorClose=null;
  function openNotesEditor(){
    if(notesEditorClose)return;
    const source=(state.task&&state.task.summary_md)||'';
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
    save.onclick=async()=>{const text=input.value.trim();if(!text){toast('笔记内容不能为空','error');return;}save.disabled=true;try{const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/summary`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({summary_md:text})});state.task.summary_md=result.summary_md;renderMarkdown(result.summary_md);close(true);hideStaleHint();toast('笔记已保存','success');}catch(error){toast(error.message,'error');save.disabled=false;}};
  }
  function mindNode(text, time, onclick, className) {
    const node = document.createElement('button');
    node.type = 'button'; node.className = `mm-node ${className || ''}`;
    if (time != null) node.append(textNode('span', formatTime(time), 'mm-time'));
    node.append(textNode('span', text, 'mm-label'));
    if (onclick) node.onclick = onclick; else node.disabled = true;
    return node;
  }
  function renderMindmap(task) {
    const root=$('#mindmap');root.replaceChildren();const chapters=task.chapters||[];
    if(!chapters.length){const box=document.createElement('div');box.className='empty-copy';box.append(textNode('p','还没有章节，无法构建思维导图。'),textNode('p','到左侧「AI 笔记」点「生成章节」即可生成。'));root.append(box);return;}
    const segments=task.segments||[];
    const tree=document.createElement('div');tree.className='mm-tree';
    const rootBranch=document.createElement('div');rootBranch.className='mm-branch';
    rootBranch.append(mindNode(task.title||'转录内容',null,null,'mm-root'));
    const kids=document.createElement('div');kids.className='mm-kids';
    chapters.forEach((chapter,index)=>{
      const kid=document.createElement('div');kid.className='mm-kid';
      const branch=document.createElement('div');branch.className='mm-branch';
      branch.append(mindNode(chapter.title||`章节 ${index+1}`,chapter.start,()=>seek(chapter.start),'mm-chapter'));
      const leaves=segments.filter(s=>s.start>=chapter.start&&s.start<=(chapter.end??Infinity)).slice(0,3);
      if(leaves.length){
        const leafBox=document.createElement('div');leafBox.className='mm-kids';
        leaves.forEach(leaf=>{
          const leafKid=document.createElement('div');leafKid.className='mm-kid';
          const text=leaf.text.length>26?leaf.text.slice(0,26)+'…':leaf.text;
          leafKid.append(mindNode(text,leaf.start,()=>{const idx=segments.indexOf(leaf);seek(leaf.start,idx);},'mm-leaf'));
          leafBox.append(leafKid);
        });
        branch.append(leafBox);
      }
      kid.append(branch);kids.append(kid);
    });
    rootBranch.append(kids);tree.append(rootBranch);root.append(tree);
  }
  function configurePlayer(task) {
    const player=$('#player'),fallback=$('#media-empty'),shell=player.closest('.player-shell');
    const oc=shell.querySelector('.audio-cover');if(oc)oc.remove();shell.classList.remove('audio-mode');
    const of=shell.querySelector('.bili-frame');if(of)of.remove();
    if(task.media_path){
      player.src=`/api/tasks/${encodeURIComponent(task.id)}/media`;player.hidden=false;fallback.hidden=true;
      // 只有真正的纯音频(录音 / 旧任务遗留音轨)才用音频卡片;平台任务已零存储,不会再落本地媒体
      if(task.source_type==='recording'||/\.(m4a|mp3|wav|ogg|aac|flac)$/.test((task.media_path||'').toLowerCase())){
        shell.classList.add('audio-mode');
        const cover=document.createElement('div');cover.className='audio-cover';
        cover.append(textNode('div','🎵','audio-icon'),textNode('div',task.title||'音频','audio-title'),textNode('div','音频轨 · 可点左侧时间戳跳转','audio-note'));
        shell.append(cover);
      }
    }else{
      player.removeAttribute('src');player.hidden=true;
      const bvid=task.source_type==='bilibili'?bvidOf(task.source):null;
      if(bvid){
        // B站零存储任务:直接用原站播放器(iframe),画面就在页内,转录处理中也能先看
        fallback.hidden=true;
        const frame=document.createElement('iframe');
        frame.className='bili-frame';frame.src=biliEmbed(bvid,0,false);
        frame.title='B站播放器';frame.allowFullscreen=true;frame.setAttribute('allow','fullscreen');
        shell.append(frame);
      }else{
        fallback.hidden=false;
        const url=originLink(null);let open=fallback.querySelector('.open-origin');
        if(url){
          if(!open){open=document.createElement('a');open.className='button primary open-origin';open.target='vt-origin';fallback.append(open);}
          open.href=url;open.textContent=({bilibili:'去 B站 观看原视频',youtube:'去 YouTube 观看原视频',douyin:'去抖音观看原视频'})[task.source_type]||'打开原视频';
          const head=fallback.querySelector('strong');if(head)head.textContent='视频在原站观看';
          const tip=fallback.querySelector('p');if(tip)tip.textContent=task.source_type==='douyin'?'视频不存本地。点击时间戳会打开抖音原视频（抖音不支持秒级定位）。':'视频不存本地。点击任意时间戳，会在原站打开并自动定位到对应时刻。';
        }else if(open){open.remove();}
      }
    }
    player.ontimeupdate=()=>{let active=-1;((state.task&&state.task.segments)||[]).forEach((segment,index)=>{if(Number(segment.start)<=player.currentTime)active=index;});if(active!==state.activeSegment){state.activeSegment=active;highlightSegment();}};
  }
  function canUseContent(task){return !!task&&task.status==='success'&&Array.isArray(task.segments)&&task.segments.length>0;}
  function statusText(task){if(!task)return '任务尚未加载，内容操作已禁用。';if(task.status==='success')return canUseContent(task)?'转录成功，可以生成摘要、章节并提问。':'任务成功但转录片段为空，内容操作已禁用。';if(task.status==='failed')return `转录失败：${task.error||'未提供错误详情'}`;if(task.status==='processing')return '正在处理转录，完成前内容操作已禁用。';return '任务已排队，完成前内容操作已禁用。';}
  function showPageError(message){const node=$('#page-error');node.textContent=message;node.hidden=false;}
  function clearPageError(){const node=$('#page-error');node.textContent='';node.hidden=true;}
  function updateContentControls(task){const enabled=canUseContent(task);['#generate-summary','#generate-chapters','#summary-template','#question','#translate-btn','#smart-para'].forEach(selector=>{const node=$(selector);if(node)node.disabled=!enabled;});$('button[type="submit"]',$('#ask-form')).disabled=!enabled;$('#ai-disabled-reason').textContent=enabled?'内容操作仅基于当前任务的转录片段。':statusText(task);const pm=$('#para-mode');if(pm){const hasSem=Boolean(task)&&Array.isArray(task.paragraphs)&&task.paragraphs.length>0;pm.hidden=!enabled;pm.textContent=hasSem?'语义分段 ✓':'本地算法分段';pm.classList.toggle('semantic',hasSem);}}
  function resetTaskContent(){state.task=null;state.activeSegment=-1;if(notesEditorClose)notesEditorClose(true);renderSegments([]);renderSubtitles([]);renderChapters([]);renderMarkdown('');renderMindmap({chapters:[]});$('#answer-list').replaceChildren(Object.assign(document.createElement('div'),{className:'empty-ai',textContent:'尚无当前任务的问答记录。'}));const player=$('#player');player.pause();player.removeAttribute('src');player.load();player.hidden=true;const bf=document.querySelector('.bili-frame');if(bf)bf.remove();$('#media-empty').hidden=false;updateContentControls(null);}
  function renderTask(task) {
    state.task=task;document.title=`${task.title||'转录详情'} · Video Transcriber`;$('#task-title').textContent=task.title||'未命名任务';$('#task-meta').textContent=`${task.source_type==='upload'?'本地上传':task.source_type==='url'?'链接导入':'任务'} · ${formatTime(task.duration||0)}`;$('#task-status').textContent=statusText(task);
    renderSegments(task.segments||[]);renderSubtitles(task.segments||[]);renderChapters(task.chapters||[]);renderMarkdown(task.summary_md||'');renderMindmap(task);configurePlayer(task);updateContentControls(task);syncTranslationToggle();clearPageError();
  }
  function scheduleRefresh(task){
    clearTimeout(state.pollTimer);
    if(!task||(task.status!=='pending'&&task.status!=='processing'))return;
    state.pollTimer=setTimeout(async()=>{
      try{
        const fresh=await api(`/api/tasks/${encodeURIComponent(state.taskId)}`,{silent401:true});
        const changed=!state.task||fresh.status!==state.task.status||(fresh.segments||[]).length!==(state.task.segments||[]).length;
        if(changed)renderTask(fresh);else{state.task=fresh;$('#task-status').textContent=statusText(fresh);}
        scheduleRefresh(fresh);
      }catch(_){scheduleRefresh(task);}
    },3000);
  }
  async function loadTask(){resetTaskContent();clearPageError();$('#workspace').setAttribute('aria-busy','true');$('#fatal').hidden=true;if(!state.taskId){showFatal('URL 中缺少任务 ID。');return;}try{const task=await api(`/api/tasks/${encodeURIComponent(state.taskId)}`);renderTask(task);seekFromHash();$('#workspace').hidden=false;$('#workspace').setAttribute('aria-busy','false');scheduleRefresh(task);}catch(error){resetTaskContent();showPageError(error.message);showFatal(error.message);return;}
    try{const health=await api('/api/health');const item=$('#export-obsidian');if(item&&health&&health.capabilities&&health.capabilities.obsidian_configured)item.hidden=false;}catch(_){/* health 拉不到不影响主功能 */}}
  function showFatal(message){state.task=null;$('#workspace').hidden=true;$('#fatal-message').textContent=message;$('#fatal').hidden=false;}
  async function generateContent(kind){if(!canUseContent(state.task)){showPageError(statusText(state.task));return;}const isChapters=kind==='chapters';if(!isChapters&&state.task.summary_md&&!window.confirm('重新生成摘要会覆盖当前已保存(含你手动编辑过)的笔记正文。继续吗？'))return;const button=$(isChapters?'#generate-chapters':'#generate-summary'),label=isChapters?'生成章节':'生成摘要';button.disabled=true;button.textContent='生成中…';clearPageError();try{const tpl=(($('#summary-template')||{}).value)||'general';const url=`/api/tasks/${encodeURIComponent(state.taskId)}/summary?template=${encodeURIComponent(tpl)}${isChapters?'&scope=chapters':''}`;const result=await api(url,{method:'POST',headers:aiHeaders()});state.task.chapters=result.chapters||[];renderChapters(state.task.chapters);renderMindmap(state.task);if(!isChapters){state.task.summary_md=result.summary_md||'';if(notesEditorClose)notesEditorClose();renderMarkdown(state.task.summary_md);hideStaleHint();}toast(isChapters?'章节已按时间顺序更新':'摘要已更新','success');}catch(error){showPageError(error.message);toast(error.message,'error');}finally{button.disabled=!canUseContent(state.task);button.textContent=label;}}
  async function askQuestion(event){event.preventDefault();if(!canUseContent(state.task)){showPageError(statusText(state.task));return;}const input=$('#question'),question=input.value.trim(),button=$('button[type="submit"]',$('#ask-form'));if(!question)return;button.disabled=true;clearPageError();const list=$('#answer-list');const placeholder=$('.empty-ai',list);if(placeholder)placeholder.remove();const card=document.createElement('article');card.className='answer';card.append(textNode('div',question,'question'),textNode('p','正在生成回答…','answer-text'));list.append(card);try{const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/questions`,{method:'POST',headers:{'Content-Type':'application/json',...aiHeaders()},body:JSON.stringify({question})});const at=$('.answer-text',card);at.textContent='';appendWithTimestamps(at,result.answer);card.append(textNode('div',result.mode==='local'?'基于转录检索':'AI 生成','source'));input.value='';}catch(error){card.remove();showPageError(error.message);toast(error.message,'error');}finally{button.disabled=!canUseContent(state.task);}}
  function syncTranslationToggle(){const tg=$('#toggle-translation');if(!tg)return;const has=state.task&&Array.isArray(state.task.translations)&&state.task.translations.some(Boolean);tg.hidden=!has;tg.textContent=state.showTranslation?'隐藏译文':'显示译文';}
  function toggleTranslation(){if($('#segments .edit-box')){toast('请先保存或取消正在编辑的片段','error');return;}state.showTranslation=!state.showTranslation;if(state.task)renderSegments(state.task.segments||[]);syncTranslationToggle();}
  async function translateAll(){
    if(!canUseContent(state.task)){showPageError(statusText(state.task));return;}
    const total=(state.task.segments||[]).length,BATCH=16,btn=$('#translate-btn'),prog=$('#translate-progress');
    if(!total)return;
    const label=btn.textContent;btn.disabled=true;btn.textContent='翻译中…';clearPageError();
    if(!Array.isArray(state.task.translations))state.task.translations=[];
    while(state.task.translations.length<total)state.task.translations.push('');
    state.showTranslation=true;
    try{
      for(let start=0;start<total;start+=BATCH){
        const slice=state.task.translations.slice(start,start+BATCH);
        if(slice.length&&slice.every(Boolean)){if(prog)prog.textContent=`已翻译 ${Math.min(start+BATCH,total)}/${total}`;continue;}
        const res=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/translate`,{method:'POST',headers:{'Content-Type':'application/json',...aiHeaders()},body:JSON.stringify({start,count:BATCH})});
        (res.translations||[]).forEach((t,i)=>{state.task.translations[start+i]=t;});
        if(!$('#segments .edit-box'))renderSegments(state.task.segments||[]);
        if(prog)prog.textContent=`翻译中… ${Math.min(start+BATCH,total)}/${total}`;
        if(res.done)break;
      }
      if(prog)prog.textContent='';syncTranslationToggle();toast('已翻译成中文，逐段对照','success');
    }catch(error){if(prog)prog.textContent='';showPageError(error.message);toast(error.message,'error');}
    finally{btn.disabled=!canUseContent(state.task);btn.textContent=label;}
  }
  async function smartParagraphs(){
    if(!canUseContent(state.task)){showPageError(statusText(state.task));return;}
    const btn=$('#smart-para'),label=btn.textContent;btn.disabled=true;btn.textContent='分段中…';clearPageError();
    try{
      const res=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/paragraphs`,{method:'POST',headers:aiHeaders()});
      state.task.paragraphs=res.paragraphs||[];
      updateContentControls(state.task);
      if(!$('#segments .edit-box'))renderSegments(state.task.segments||[]);
      toast(`已按语义分成 ${res.count} 段`,'success');
    }catch(error){showPageError(error.message);toast(error.message,'error');}
    finally{btn.disabled=!canUseContent(state.task);btn.textContent=label;}
  }
  async function saveToObsidian(){$('#export-menu').hidden=true;try{const result=await api(`/api/tasks/${encodeURIComponent(state.taskId)}/obsidian`,{method:'POST'});toast(`已存入 Obsidian：${result.note_path}`,'success');}catch(error){toast(error.message,'error');}}
  function downloadExport(format){if(format==='obsidian'){saveToObsidian();return;}const link=document.createElement('a');link.href=`/api/tasks/${encodeURIComponent(state.taskId)}/export/${format}`;link.download='';document.body.append(link);link.click();link.remove();$('#export-menu').hidden=true;toast(`正在导出 ${format.toUpperCase()}`,'success');}
  function closeMenus(except=null){$$('.menu').forEach(menu=>{if(menu!==except)menu.hidden=true;});}
  function toggleMenu(button,menu){const opening=menu.hidden;closeMenus(menu);menu.hidden=!opening;button.setAttribute('aria-expanded',String(opening));}
  installTabs('[data-left-tab]','left');installTabs('[data-right-tab]','right');
  $('#generate-summary').addEventListener('click',()=>generateContent('summary'));$('#generate-chapters').addEventListener('click',()=>generateContent('chapters'));$('#ask-form').addEventListener('submit',askQuestion);
  const on=(selector,event,handler)=>{const node=$(selector);if(node)node.addEventListener(event,handler);};
  on('#edit-notes','click',openNotesEditor);
  on('#smart-para','click',smartParagraphs);
  on('#translate-btn','click',translateAll);
  on('#toggle-translation','click',toggleTranslation);
  on('#copy-notes','click',()=>{const md=state.task&&state.task.summary_md;if(!md){toast('没有可复制的笔记','error');return;}copyText(md,'笔记');});
  $('#export-button').addEventListener('click',event=>{event.stopPropagation();toggleMenu(event.currentTarget,$('#export-menu'));});
  $('#share-button').addEventListener('click',event=>{event.stopPropagation();toggleMenu(event.currentTarget,$('#share-menu'));});
  $('#export-menu').addEventListener('click',event=>{const button=event.target.closest('[data-export]');if(button)downloadExport(button.dataset.export);});
  $('#share-menu').addEventListener('click',event=>{const button=event.target.closest('[data-share]');if(!button)return;if(button.dataset.share==='copy')copyText(location.href,'链接');else if(button.dataset.share==='native'&&navigator.share)navigator.share({title:document.title,url:location.href}).catch(()=>{});else copyText(location.href,'链接');closeMenus();});
  $$('.menu').forEach(menu=>menu.addEventListener('click',event=>event.stopPropagation()));document.addEventListener('click',()=>closeMenus());
  document.addEventListener('keydown',event=>{if(event.key==='Escape')closeMenus();const tag=document.activeElement?.tagName;if(['INPUT','TEXTAREA','SELECT','BUTTON'].includes(tag))return;const player=$('#player');if(!player.getAttribute('src'))return;if(event.key===' '){event.preventDefault();player.paused?player.play():player.pause();}if(event.key==='ArrowLeft'){event.preventDefault();player.currentTime=Math.max(0,player.currentTime-5);}if(event.key==='ArrowRight'){event.preventDefault();player.currentTime=Math.min(player.duration||Infinity,player.currentTime+5);}});
  loadTask();
})();
