/** A2真实链路验收。先运行seed_mindmap.py；8812 mock、8814隔离Web、8815源码预览。
 * CDP_PORT=9222 UX_OUT=/tmp/vt-a2-0908/out/final node scripts/ux-harness/probes/a2-workspace.mjs
 */
import {Chrome} from '../cdp.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
if(process.env.CDP_PORT!=='9222')throw Error('必须显式指定 CDP_PORT=9222');
const BASE='http://127.0.0.1:8815',OUT=process.env.UX_OUT||'/tmp/vt-a2-0908/out/final';mkdirSync(OUT,{recursive:true});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const pages=async()=>(await(await fetch('http://127.0.0.1:9222/json/list')).json()).length;
const pageBefore=await pages(),c=await Chrome.launch({width:1280,height:900}),j=s=>c.js(s),results={};
const ownedContext=c._ownedContextId;
// CDP helpers scroll into view before measuring; smooth scrolling/layout can still move
// the target. Wait for two stable physical positions before dispatching a real click.
async function stablePoint(read){let previous=null,stable=0;for(let i=0;i<20;i++){const point=await read();if(!point)return point;if(previous&&Math.abs(point.x-previous.x)<.5&&Math.abs(point.y-previous.y)<.5)stable++;else stable=0;if(stable>=2)return point;previous=point;await wait(100);}throw Error('点击目标仍在移动');}
const originalCenter=c._elementCenter.bind(c),originalText=c.findByText.bind(c);
c._elementCenter=selector=>stablePoint(()=>originalCenter(selector));
c.findByText=(text,options)=>stablePoint(()=>originalText(text,options));

let mobileMode=false;
const scope='[role=tablist][aria-label="AI 工作区"]';
async function until(expr,timeout=25000){const t=Date.now();while(Date.now()-t<timeout){if(await j(expr))return;await wait(80);}throw Error('超时:'+expr);}
async function tab(name){const selector=scope+' button:nth-child('+({'AI 笔记':1,'问 AI':2,'思维导图':3}[name])+')';if(mobileMode){const p=await c._elementCenter(selector);await c.tap(p.x,p.y);}else await c.click(selector);await wait(120);}
async function go(id='seedmmrich'){await j(`const video=document.querySelector('video');if(video){video.pause();video.currentTime=0;}localStorage.removeItem('vt-player-time:'+${JSON.stringify(id)});true`).catch(()=>{});await c.goto(BASE+'/tasks/'+id,scope);await until(`!!document.querySelector('[data-ai-panel="notes"]')`);if(!mobileMode)await tab('AI 笔记');await wait(300);if(await j('document.visibilityState')!=='visible')throw Error('hidden');}
async function shot(name){if(!mobileMode)await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});await c.shot(OUT+'/'+name+'.png');}
const toast=`document.querySelector('[role=region][aria-label="通知"]')?.innerText||''`;
async function fillLabel(label,value){const id=await j(`Array.from(document.querySelectorAll('[role=dialog] label')).find(e=>e.textContent.includes(${JSON.stringify(label)}))?.htmlFor`);if(!id)throw Error('missing field '+label);await j(`document.getElementById(${JSON.stringify(id)}).value='';true`);await c.type('#'+id,value);}
async function config(prefix='ok'){await c.click('[aria-label="账号与外观"], [aria-label="账号与设置"]');await c.clickText('AI 设置',{within:'[role=menu]'});await until(`!!document.querySelector('[role=dialog]')`);await wait(300);await fillLabel('接口地址',`http://lvh.me:8812/${prefix}/v1`);await fillLabel('模型名','mock-gpt');await fillLabel('API Key','probe-ai-only');await c.clickText('保存',{within:'[role=dialog]'});await until(`!document.querySelector('[role=dialog]')`);await wait(150);await until(`!document.querySelector('[aria-label="关闭通知"]')`,10000);}
const countSummary=()=>c.requests().filter(x=>x.method==='POST'&&/\/summary(?:\?|$)/.test(x.url)).length;
const bodyNotes=`document.querySelector('[data-ai-panel=notes]').textContent`;
const cases={
 async disconnect(){
  await go();await config('ok');await tab('问 AI');
  const allMessages=`async()=>{const base='/api/tasks/seedmmrich/conversations';const list=await(await fetch(base)).json();return (await Promise.all(list.items.map(async t=>(await(await fetch(base+'/'+t.id)).json()).messages))).flat();}`;
  const before=await j(`(${allMessages})()`);
  const cancelled='断连不落库 '+Date.now(),next='断连后立即提问 '+Date.now();
  await c.type('[aria-label="向 AI 提问"]',cancelled);await c.clickText('发送',{within:'[data-ai-panel=ask]'});
  await until(`document.querySelector('[data-pending=true]')?.textContent.includes('根据转录')`);
  const partial=await j(`document.querySelector('[data-pending=true]').textContent`);
  await c.clickText('取消等待');await until(`!document.querySelector('[data-pending=true]')`);
  await j(`document.querySelector('[aria-label="向 AI 提问"]').select();true`);await c.type('[aria-label="向 AI 提问"]',next);
  const start=Date.now();await c.clickText('发送',{within:'[data-ai-panel=ask]'});
  await until(`document.querySelector('[data-pending=true]')?.textContent.includes('根据转录')`,5000);const firstMs=Date.now()-start;
  await until(`!document.querySelector('[data-pending=true]')`,6000);const doneMs=Date.now()-start;
  await wait(2500);const after=await j(`(${allMessages})()`);
  const cancelledStored=after.some(m=>m.content===cancelled),nextStored=after.filter(m=>m.content===next).length;
  await shot('disconnect');return {partial,firstMs,doneMs,cancelled,next,before:before.length,after:after.length,cancelledStored,nextStored,pass:!cancelledStored&&nextStored===1&&after.length===before.length+2&&firstMs<3000&&doneMs<5000};
 },

 async cardSeek(){
  await go();await tab('思维导图');await wait(700);await until(`document.querySelector('video').readyState>=1`);await j(`document.querySelector('video').pause();document.querySelector('video').currentTime=50;true`);await wait(200);await c.click('[data-node-id=root] h3');await wait(250);const seek=await j(`document.querySelector('video').currentTime`);return {seek,pass:seek<1};
 },
 async savedFeedback(){
  await go();await tab('思维导图');await wait(700);await c.click('[data-node-id=root] h3');await wait(500);await c.clickText('编辑',{within:'[data-node-id=root]'});await until(`!!document.querySelector('[data-node-id=root] input')`);await c.type('[data-node-id=root] input',' 保存验证');await wait(200);await c.clickText('保存',{within:'[data-node-id=root]'});let seen=false;for(let i=0;i<12;i++){if(await j(`Array.from(document.querySelectorAll('[role=status]')).some(e=>e.textContent==='已保存')`)){seen=true;break;}await wait(100);}await wait(1650);const cleared=await j(`!Array.from(document.querySelectorAll('[role=status]')).some(e=>e.textContent==='已保存')`);return {seen,cleared,pass:seen&&cleared};
 },
 async stream(){
  await go();await config('ok');await tab('问 AI');c.reset_requests();
  await c.type('[aria-label="向 AI 提问"]','说明目标与证据之间的关系');
  const started=Date.now();await c.clickText('发送',{within:'[data-ai-panel=ask]'});
  const samples=[];
  while(Date.now()-started<15000){
   const sample=await j(`({pending:!!document.querySelector('[data-pending=true]'),text:document.querySelector('[data-pending=true]')?.textContent||''})`);
   samples.push({ms:Date.now()-started,...sample});
   if(!sample.pending&&samples.length>2)break;await wait(90);
  }
  const partial=samples.filter(x=>x.pending&&x.text.includes('根据转录'));
  const final=await j(`document.querySelector('[data-ai-panel=ask]').innerText`);
  const requests=c.requests().filter(x=>x.method==='POST'&&x.url.endsWith('/questions')).length;
  await shot('stream');
  return {samples,firstTextMs:partial[0]?.ms,doneMs:samples.at(-1).ms,requests,final:final.slice(-900),pass:partial.length>=3&&new Set(partial.map(x=>x.text)).size>=3&&!samples.at(-1).pending&&requests===1&&final.includes('这些证据支持什么结论')&&!partial.some(x=>x.text.includes('"answer"'))};
 },
 async compatibility(){
  await go();const modes=[];
  for(const mode of ['json','e401','e429','drop']){
   await config(mode);await tab('问 AI');c.reset_requests();await c.type('[aria-label="向 AI 提问"]','验证回退 '+mode);await c.clickText('发送',{within:'[data-ai-panel=ask]'});
   await until(`document.querySelector('[aria-label="向 AI 提问"]').value===''`,5000);await until(`!document.querySelector('[data-pending=true]')`,20000);await wait(200);if(c.requests().filter(x=>x.method==='POST'&&x.url.endsWith('/questions')).length!==1)throw Error('回退场景必须恰好一次真实提问');
   modes.push({mode,text:await j(`document.querySelector('[data-ai-panel=ask]').innerText.slice(-1600)`)});
  }
  await shot('compatibility');return {modes,pass:modes[0].text.includes('根据转录，先明确目标')&&modes[1].text.includes('身份验证失败')&&modes[2].text.includes('限流')&&modes[3].text.includes('转录检索')};
 },
 async map(){
  const sizes=[];for(const task of ['seedmmrich','seedmmbig']){
   await go(task);await tab('思维导图');await until(`!!document.querySelector('[data-density]')`);await wait(650);
   sizes.push(await j(`(()=>{const stage=document.querySelector('[data-density]'),card=stage.querySelector('[data-node-id]'),host=document.querySelector('[role=application]');const r=host.getBoundingClientRect();return {task:${JSON.stringify(task)},scale:parseFloat(stage.style.getPropertyValue('--map-scale')),font:parseFloat(getComputedStyle(card.querySelector('h3')).fontSize),nodes:stage.querySelectorAll('[data-node-id]').length,hostH:r.height,overflow:document.documentElement.scrollWidth-innerWidth}})()`));
   await shot(task);
  }
  await go();await tab('思维导图');await wait(400);await until(`document.querySelector('video').readyState>=1`);await j(`document.querySelector('video').currentTime=50;window.__clicks=[];document.addEventListener('click',e=>window.__clicks.push({node:e.target.closest('[data-node-id]')?.dataset.nodeId,tag:e.target.tagName}),true);true`);await wait(300);await c.click('[data-node-id="root"] h3');await wait(250);const seek=await j(`document.querySelector('video').currentTime`);const clickInfo=await j(`({events:window.__clicks,selected:document.querySelector('[data-selected=true]')?.dataset.nodeId,time:document.querySelector('[data-node-id=root] [aria-label^=跳到]')?.getAttribute('aria-label'),toast:${toast}})`);
  await wait(500);await c.clickText('编辑',{within:'[data-node-id="root"]'});await until(`!!document.querySelector('[data-node-id="root"] input')`);await c.type('[data-node-id="root"] input',' 已验证');await c.clickText('保存',{within:'[data-node-id="root"]'});
  await until(`document.querySelector('[data-ai-panel=mindmap]').innerText.includes('已保存')`);const saved=await j(`document.querySelector('[data-ai-panel=mindmap]').innerText.includes('已保存')`);await shot('saved');await wait(1650);const cleared=await j(`!Array.from(document.querySelectorAll('[role=status]')).some(e=>e.textContent==='已保存')`);
  await go();await tab('思维导图');await wait(700);
  await j(`document.querySelector('video').pause();document.querySelector('video').currentTime=50;true`);const center=await c._elementCenter('[data-node-id="root"] h3');await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...center});await c.send('Input.dispatchMouseEvent',{type:'mousePressed',...center,button:'left',clickCount:1});await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:center.x+35,y:center.y+25,buttons:1});await c.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:center.x+35,y:center.y+25,button:'left',clickCount:1});await wait(200);const afterDrag=await j(`document.querySelector('video').currentTime`);await go();await tab('思维导图');await wait(700);await j(`document.querySelector('video').pause();document.querySelector('video').currentTime=50;true`);await c.click('[data-node-id="root"] button[aria-expanded]');await wait(100);const afterButton=await j(`document.querySelector('video').currentTime`);
  return {sizes,seek,clickInfo,afterDrag,afterButton,saved,cleared,pass:afterDrag===50&&afterButton===50&&sizes.every(x=>x.scale>=.85&&x.overflow===0)&&seek<1&&saved&&cleared};
 },
 async progress(){
  await go('seedmmempty');await config('d200');
  await j(`window.__jobSeen=0;window.__fetch=window.fetch;window.fetch=async(...args)=>{const response=await window.__fetch(...args);if(String(args[0]).includes('/summary-job')&&response.ok){const value=await response.clone().json();if(value.job&&['queued','running'].includes(value.job.status)){window.__jobSeen++;if(window.__jobSeen===2){value.job.progress=65;value.job.completed_steps=2;}if(window.__jobSeen===3){value.job.progress=2;value.job.completed_steps=0;value.job.stage='旧轮询进度';}return new Response(JSON.stringify(value),{status:200,headers:response.headers});}}return response;};true`);
  await c.clickText('生成笔记',{within:'[data-ai-panel=notes]'});const trace=[];const start=Date.now();let progressShot=false;
  while(Date.now()-start<100000){
   const item=await j(`(()=>{const p=document.querySelector('[data-ai-panel=notes] [role=progressbar]');return {percent:p?Number(p.getAttribute('aria-valuenow')):null,width:p?.firstElementChild?.getBoundingClientRect().width||0,text:${bodyNotes},seen:window.__jobSeen,done:(${toast}).includes('AI 笔记已生成')}})()`);
   trace.push({ms:Date.now()-start,...item});if(!progressShot&&item.percent!==null&&item.seen>=3){await shot('progress-active');progressShot=true;}if(item.done)break;await wait(150);
  }
  await j('window.fetch=window.__fetch;true');const values=trace.filter(x=>x.percent!==null);await shot('progress');
  return {trace,pass:trace.at(-1).done&&Math.max(...trace.map(x=>x.seen))>=3&&values.every((x,i)=>i===0||x.percent>=values[i-1].percent)&&!trace.some(x=>x.text.includes('综合整段转录'))};
 },
 async cancel(){
  await go();await config('ok');await tab('问 AI');await c.type('[aria-label="向 AI 提问"]','流式取消保留草稿');await c.clickText('发送',{within:'[data-ai-panel=ask]'});await until(`document.querySelector('[data-pending=true]')?.textContent.includes('根据转录')`);await c.clickText('取消等待');await wait(200);const immediate=await j(`({draft:document.querySelector('[aria-label="向 AI 提问"]').value,pending:!!document.querySelector('[data-pending=true]')})`);await wait(2300);const late=await j(`document.querySelector('[aria-label="向 AI 提问"]').value`);return {immediate,late,pass:!immediate.pending&&immediate.draft==='流式取消保留草稿'&&late===immediate.draft};
 },
 async mobile(){
  mobileMode=true;await c.viewport(375,812,true,true);await go();await j(`document.querySelector('[data-pane]').scrollTop=0;true`);await wait(300);await c.tapText('AI 工作区',{within:'[aria-label="切换工作区"]'});await until(`document.querySelector('[data-pane]').dataset.pane==='aside'`);await tab('思维导图');await wait(500);
  for(let i=0;i<10;i++){const p=await c._elementCenter('[aria-label="缩小"]');await c.tap(p.x,p.y);await wait(100);}
  const values=await j(`(()=>{const host=document.querySelector('[role=application]'),r=host.getBoundingClientRect(),stage=document.querySelector('[data-density]'),cards=Array.from(stage.querySelectorAll('[data-node-id] button')).filter(e=>getComputedStyle(e).display!=='none');return {scale:stage.style.getPropertyValue('--map-scale'),canvas:{top:r.top,bottom:r.bottom,h:r.height},pageH:document.documentElement.scrollHeight,viewport:innerHeight,overflow:document.documentElement.scrollWidth-innerWidth,controls:cards.map(e=>({text:e.textContent,w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height,opacity:getComputedStyle(e).opacity}))}})()`);
  await shot('mobile');return {values,pass:values.controls.length>0&&values.controls.every(x=>x.w>=44&&x.h>=44&&Number(x.opacity)>0)&&values.canvas.bottom<=813&&values.canvas.h>100&&values.pageH<=813&&values.overflow===0};
 }
};
try{
 await c.login('member-active-2@example.test','probe-pass-12345',{baseUrl:BASE});
 for(const name of process.argv.slice(2).length?process.argv.slice(2):['stream','compatibility','cancel','disconnect','map','progress','mobile']){
  try{results[name]=await cases[name]();console.log(name,JSON.stringify(results[name]));}
  catch(e){results[name]={error:String(e),pass:false};console.log(name,String(e));await shot(name+'-error');}
 }
 results.console=c.console_errors();
}finally{await c.close();const inspector=new Chrome({port:9222});const version=await(await fetch('http://127.0.0.1:9222/json/version')).json();await inspector._connectSocket(version.webSocketDebuggerUrl);const contexts=await inspector.send('Target.getBrowserContexts');inspector.ws.close();results.pages={before:pageBefore,after:await pages(),ownContextReleased:!contexts.browserContextIds.includes(ownedContext)};writeFileSync(OUT+'/results.json',JSON.stringify(results,null,2));console.log('end',JSON.stringify({console:results.console,pages:results.pages}));}
if(results.console?.length||Object.values(results).some(x=>x.pass===false)||!results.pages.ownContextReleased||results.pages.before!==results.pages.after)process.exitCode=1;
