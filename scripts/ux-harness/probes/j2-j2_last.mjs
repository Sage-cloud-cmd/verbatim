/** J2 最后：冲突后再存一次 / 深链 #t= / 页面可见性刷新 / 播放进度记忆。 */
import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT, press, F2 } from "./j2_lib.mjs";
const BASE="http://127.0.0.1:8844";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-last", 1280, 900);
try {
  say("## AD 冲突之后再按一次「保存」还能不能成");
  await detail(chrome, "j2-short");
  await chrome.js(`document.querySelector('video').pause()`);
  await chrome.js(`window.__net=[];window.__toasts=[];const of=window.fetch; window.fetch=async(...a)=>{const u=String(a[0]);const m=(a[1]&&a[1].method)||'GET';const r=await of(...a); let b=''; try{b=(await r.clone().text()).slice(0,90)}catch{} window.__net.push({m,url:u.replace(location.origin,''),status:r.status,body:r.ok?undefined:b}); return r;};
    new MutationObserver(()=>{for(const t of document.querySelectorAll('[role="status"],[role="alert"]')){const x=t.innerText.replace(/\\n+/g,' / ').trim(); if(x&&!window.__toasts.some(y=>y===x)) window.__toasts.push(x.slice(0,130));}}).observe(document.body,{subtree:true,childList:true,characterData:true}); true;`);
  const rev = await chrome.js(`(async()=>{const r=await fetch('/api/tasks/j2-short'); return (await r.json()).content_revision})()`);
  await chrome.js(`(()=>{document.querySelector('[data-seg="11"]').focus(); return true})()`);
  await press(chrome, F2); await new Promise(r=>setTimeout(r,400));
  await chrome.send("Input.insertText", { text: "冲突重试实验用的改动" });
  await chrome.js(`(async()=>{ await new Promise((res)=>{const x=new XMLHttpRequest(); x.open('PATCH','/api/tasks/j2-short/segments/1'); x.setRequestHeader('content-type','application/json'); x.onload=()=>res(x.status); x.send(JSON.stringify({text:'另一端写的第二句', expected_content_revision:${rev}}));}); return true })()`);
  const saveClick = async () => { const b=await chrome.js(`(()=>{const e=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='保存'); if(!e) return null; const r=e.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`); if(!b) return false; await chrome.clickAt(b.x,b.y); return true; };
  await chrome.js(`window.__net=[];window.__toasts=[]`);
  await saveClick(); await new Promise(r=>setTimeout(r,1200));
  say(`  第 1 次保存: ${await chrome.js(`JSON.stringify(window.__net)`)} / ${await chrome.js(`JSON.stringify(window.__toasts)`)}`);
  await chrome.js(`window.__net=[];window.__toasts=[]`);
  await new Promise(r=>setTimeout(r,4000));  // 等 4 秒，看有没有自动轮询刷新版本
  say(`  等 4 秒期间的网络（success 任务是否轮询）: ${await chrome.js(`JSON.stringify(window.__net)`)}`);
  await saveClick(); await new Promise(r=>setTimeout(r,1200));
  say(`  第 2 次保存: ${await chrome.js(`JSON.stringify(window.__net)`)} / ${await chrome.js(`JSON.stringify(window.__toasts)`)}`);
  say(`  编辑器还在=${await chrome.js(`!!document.querySelector('textarea')`)}，内容=${await chrome.js(`JSON.stringify((document.querySelector('textarea')||{}).value||'')`)}`);

  say("\n## AE 深链 #t=");
  await chrome.goto(`${BASE}/tasks/j2-video#t=420`, "[data-seg]");
  await chrome.js(RECORDER);
  await new Promise(r=>setTimeout(r,1500));
  const dl = await chrome.js(`(()=>{const v=document.querySelector('video'); const a=document.querySelector('[data-seg][data-active="true"]'); const hint=document.querySelector('[class*="deepLink"]'); return {ct:+v.currentTime.toFixed(1), paused:v.paused, active:a&&+a.getAttribute('data-seg'), scroll:window.__scroller.scrollTop, hint:hint&&hint.innerText.replace(/\\n+/g,' ')}})()`);
  say(`  #t=420 → ${JSON.stringify(dl)}（期望 ct≈420，高亮 ≈350 句）`);
  await chrome.shot(`${OUT}/deeplink.png`);

  say("\n## AF 播放进度是否记住（同一标签页内切走再回来 / 重新打开）");
  await chrome.js(`(()=>{const v=document.querySelector('video'); v.currentTime=500; v.pause(); return true})()`);
  await new Promise(r=>setTimeout(r,600));
  await chrome.goto(`${BASE}/`, "body");
  await new Promise(r=>setTimeout(r,700));
  await chrome.goto(`${BASE}/tasks/j2-video`, "[data-seg]");
  await new Promise(r=>setTimeout(r,900));
  say(`  工作台绕一圈回来: ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(1)`)}（离开时 500s）`);
  await chrome.js(`(()=>{const v=document.querySelector('video'); v.currentTime=500; return true})()`);
  await new Promise(r=>setTimeout(r,500));
  await chrome.send("Page.navigate", { url: `${BASE}/tasks/j2-video` });
  await new Promise(r=>setTimeout(r,1500));
  say(`  直接刷新: ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(1)`)}`);
  say(`  浏览器后退能否回到工作台并保住位置: history.length=${await chrome.js(`history.length`)}`);

  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-last.log`, log.join("\n")); }
