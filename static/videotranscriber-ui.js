(function(){
  const sprite=`<svg id="vt-icon-sprite" aria-hidden="true" style="display:none" xmlns="http://www.w3.org/2000/svg">
    <symbol id="i-home" viewBox="0 0 24 24"><path d="m4 11 8-7 8 7v9H8v-7h8v7"/></symbol>
    <symbol id="i-files" viewBox="0 0 24 24"><path d="M4 6h6l2 2h8v11H4zM4 10h16"/></symbol>
    <symbol id="i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></symbol>
    <symbol id="i-search" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4.5 4.5"/></symbol>
    <symbol id="i-ai" viewBox="0 0 24 24"><path d="m12 3 1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6zM18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8z"/></symbol>
    <symbol id="i-extension" viewBox="0 0 24 24"><path d="M4 4h6v2a2 2 0 1 0 4 0V4h6v6h-2a2 2 0 1 0 0 4h2v6h-6v-2a2 2 0 1 0-4 0v2H4v-6h2a2 2 0 1 0 0-4H4z"/></symbol>
    <symbol id="i-storage" viewBox="0 0 24 24"><ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6M4.5 11.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/></symbol>
    <symbol id="i-out" viewBox="0 0 24 24"><path d="M10 5H5v14h5M14 8l4 4-4 4m4-4H9"/></symbol>
    <symbol id="i-menu" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></symbol>
    <symbol id="i-close" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></symbol>
    <symbol id="i-upload" viewBox="0 0 24 24"><path d="M12 16V4m0 0L8 8m4-4 4 4M5 14v6h14v-6"/></symbol>
    <symbol id="i-link" viewBox="0 0 24 24"><path d="m10 14 4-4M8.5 16.5 7 18a3.54 3.54 0 0 1-5-5l3-3a3.54 3.54 0 0 1 5 0M15.5 7.5 17 6a3.54 3.54 0 0 1 5 5l-3 3a3.54 3.54 0 0 1-5 0"/></symbol>
    <symbol id="i-mic" viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7"/></symbol>
    <symbol id="i-paste" viewBox="0 0 24 24"><path d="M9 3h6v4H9zM7 5H5v16h14V5h-2M8 12h8M8 16h6"/></symbol>
    <symbol id="i-arrow-left" viewBox="0 0 24 24"><path d="M19 12H5m5-5-5 5 5 5"/></symbol>
    <symbol id="i-chevron" viewBox="0 0 24 24"><path d="m9 7 5 5-5 5"/></symbol>
    <symbol id="i-check" viewBox="0 0 24 24"><path d="m5 12.5 4.3 4.3L19 7"/></symbol>
    <symbol id="i-retry" viewBox="0 0 24 24"><path d="M19 8a8 8 0 1 0 1 7M19 4v4h-4"/></symbol>
    <symbol id="i-play" viewBox="0 0 24 24"><path d="m9 6 9 6-9 6z"/></symbol>
    <symbol id="i-pause" viewBox="0 0 24 24"><path d="M9 6v12M15 6v12"/></symbol>
    <symbol id="i-share" viewBox="0 0 24 24"><path d="M12 15V4m0 0L8 8m4-4 4 4M5 13v7h14v-7"/></symbol>
    <symbol id="i-export" viewBox="0 0 24 24"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 18v2h14v-2"/></symbol>
    <symbol id="i-edit" viewBox="0 0 24 24"><path d="M4 20h4L19 9a2.12 2.12 0 0 0-3-3L5 17zM14.5 7.5l3 3"/></symbol>
    <symbol id="i-send" viewBox="0 0 24 24"><path d="m4 4 16 8-16 8 3-8zM7 12h13"/></symbol>
    <symbol id="i-note" viewBox="0 0 24 24"><path d="M6 3h9l3 3v15H6zM9 10h6M9 14h6M9 18h4"/></symbol>
    <symbol id="i-chat" viewBox="0 0 24 24"><path d="M4 5h16v12H9l-5 4z"/></symbol>
    <symbol id="i-map" viewBox="0 0 24 24"><circle cx="6" cy="12" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="18" cy="18" r="2"/><path d="M8 12h4m0 0 4-5m-4 5 4 5"/></symbol>
    <symbol id="i-transcript" viewBox="0 0 24 24"><path d="M5 5h14M5 10h14M5 15h10M5 20h7"/></symbol>
  </svg>`;
  document.body.insertAdjacentHTML('afterbegin',sprite);
  document.querySelectorAll('use[href^="videotranscriber-icons.svg#"]').forEach(use=>use.setAttribute('href',use.getAttribute('href').replace('videotranscriber-icons.svg','')));
  const $=(selector,root=document)=>root.querySelector(selector);
  const $$=(selector,root=document)=>Array.from(root.querySelectorAll(selector));
  const icon=(name)=>`<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  let toastTimer;

  function showToast(message){
    let toast=$('#global-toast');
    if(!toast){toast=document.createElement('div');toast.id='global-toast';toast.className='toast';toast.setAttribute('role','status');toast.setAttribute('aria-live','polite');document.body.appendChild(toast)}
    toast.textContent=message;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer=setTimeout(()=>toast.classList.remove('is-visible'),2600);
  }
  window.vtShowToast=showToast;

  const body=document.body;
  const navToggle=$('[data-nav-toggle]');
  const menuButton=$('[data-menu-button]');
  let scrim=$('[data-nav-scrim]');
  try{if(localStorage.getItem('vt:nav-expanded')==='true')body.classList.add('nav-expanded')}catch(_){}
  if(navToggle)navToggle.addEventListener('click',()=>{
    const expanded=!body.classList.contains('nav-expanded');
    body.classList.toggle('nav-expanded',expanded);
    navToggle.setAttribute('aria-expanded',String(expanded));
    try{localStorage.setItem('vt:nav-expanded',String(expanded))}catch(_){}
  });
  function setMenu(open){
    body.classList.toggle('nav-open',open);
    if(menuButton)menuButton.setAttribute('aria-expanded',String(open));
    if(scrim)scrim.hidden=!open;
  }
  if(menuButton)menuButton.addEventListener('click',()=>setMenu(!body.classList.contains('nav-open')));
  if(scrim)scrim.addEventListener('click',()=>setMenu(false));

  $$('[data-phase2]').forEach(button=>button.addEventListener('click',()=>showToast('这个设置页面将在第二批完成。')));
  $$('[data-logout]').forEach(button=>button.addEventListener('click',()=>{location.href='videotranscriber-auth.html'}));
  $$('[data-row-menu]').forEach(button=>button.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();showToast('可在这里重命名、导出或删除文件。')}));
  $$('[data-share]').forEach(button=>button.addEventListener('click',async()=>{
    try{await navigator.clipboard.writeText(location.href);showToast('页面链接已复制。')}catch(_){showToast('分享链接已准备好。')}
  }));
  $$('[data-export]').forEach(button=>button.addEventListener('click',()=>showToast('已打开导出格式选择。')));

  const searchData=[
    {mark:'UP',title:'产品周会录屏 · 08-19 下午场',source:'本地上传',meta:'52:14，中文',href:'videotranscriber-detail.html'},
    {mark:'YT',title:'Andrej Karpathy · Deep Dive into LLMs',source:'YouTube',meta:'3:31:24，English',href:'videotranscriber-detail.html'},
    {mark:'B',title:'为什么大部分设计系统最后都烂尾了',source:'Bilibili',meta:'28:07，中文',href:'videotranscriber-detail.html'},
    {mark:'REC',title:'用户访谈 07 · 关于导入流程的抱怨',source:'浏览器录制',meta:'41:36，中文',href:'videotranscriber-detail.html'},
    {mark:'TXT',title:'Rich Hickey · Simple Made Easy',source:'文字记录',meta:'1:01:26，English',href:'videotranscriber-detail.html'}
  ];
  let dialog=$('#global-search-dialog');
  if(!dialog){
    dialog=document.createElement('dialog');
    dialog.id='global-search-dialog';
    dialog.className='search-dialog';
    dialog.setAttribute('aria-labelledby','global-search-title');
    dialog.innerHTML=`<div class="search-head"><div class="search-field">${icon('search')}<label class="sr-only" id="global-search-title" for="global-search-input">搜索所有转录</label><input class="input" id="global-search-input" type="search" autocomplete="off" placeholder="输入标题、来源或关键词"></div><button class="icon-button" type="button" data-search-close aria-label="关闭搜索">${icon('close')}</button></div><div class="search-results" id="global-search-results"></div><div class="search-foot"><span>搜索标题和来源</span><span>↑ ↓ 选择，Esc 关闭</span></div>`;
    document.body.appendChild(dialog);
  }
  const searchInput=$('#global-search-input',dialog);
  const searchResults=$('#global-search-results',dialog);
  function escapeHtml(value){return String(value).replace(/[&<>'"]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]))}
  function renderSearch(query=''){
    const normalized=query.trim().toLocaleLowerCase('zh-CN');
    const matches=searchData.filter(item=>!normalized||`${item.title} ${item.source} ${item.meta}`.toLocaleLowerCase('zh-CN').includes(normalized));
    if(!matches.length){searchResults.innerHTML='<p class="search-empty">没有找到匹配内容。换一个标题、来源或关键词试试。</p>';return}
    searchResults.innerHTML=matches.map(item=>`<button class="search-result" type="button" data-href="${item.href}"><span class="source-mark">${escapeHtml(item.mark)}</span><span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.source)}，${escapeHtml(item.meta)}</small></span><span class="result-meta">打开</span></button>`).join('');
    $$('.search-result',searchResults).forEach((result,index,results)=>{
      result.addEventListener('click',()=>{location.href=result.dataset.href});
      result.addEventListener('keydown',event=>{if(!['ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();const next=event.key==='ArrowDown'?Math.min(index+1,results.length-1):index-1;if(next<0)searchInput.focus();else results[next].focus()});
    });
  }
  function openSearch(){renderSearch();dialog.showModal();requestAnimationFrame(()=>searchInput.focus())}
  $$('[data-search]').forEach(button=>button.addEventListener('click',openSearch));
  $('[data-search-close]',dialog).addEventListener('click',()=>dialog.close());
  searchInput.addEventListener('input',()=>renderSearch(searchInput.value));
  searchInput.addEventListener('keydown',event=>{if(event.key==='ArrowDown'){event.preventDefault();$('.search-result',searchResults)?.focus()}});
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close()});
  document.addEventListener('keydown',event=>{
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'){event.preventDefault();openSearch()}
    if(event.key==='Escape'&&body.classList.contains('nav-open'))setMenu(false);
  });
})();
