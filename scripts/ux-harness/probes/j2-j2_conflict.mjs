/** J2-6 冲突分支：另一个客户端改过之后本地再保存。 */
import { writeFileSync } from "node:fs";
import { open, detail, OUT, press, F2, ESC } from "./j2_lib.mjs";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-conflict", 1280, 900);
try {
  await detail(chrome, "j2-short");
  await chrome.js(`document.querySelector('video').pause()`);
  await chrome.js(`
    window.__net=[]; window.__toasts=[];
    const of=window.fetch; window.fetch=async (...a)=>{ const t0=performance.now(); const url=String(a[0]); const m=(a[1]&&a[1].method)||'GET';
      const r=await of(...a); const c=r.clone(); let body=''; try{body=(await c.text()).slice(0,160)}catch{}
      window.__net.push({m,url:url.replace(location.origin,''),status:r.status,ms:+(performance.now()-t0).toFixed(1), body: r.ok?undefined:body}); return r; };
    const ot=new MutationObserver(()=>{ for(const t of document.querySelectorAll('[role="status"],[role="alert"]')) { const txt=t.innerText.replace(/\\n+/g,' / ').trim(); if(txt && !window.__toasts.some(x=>x.txt===txt)) window.__toasts.push({txt:txt.slice(0,160), t:+performance.now().toFixed(0)}); } });
    ot.observe(document.body,{subtree:true,childList:true,characterData:true});
    true;`);
  const rev = await chrome.js(`(async()=>{const r=await fetch('/api/tasks/j2-short'); const j=await r.json(); return j.content_revision})()`);
  say(`  当前 content_revision = ${rev}`);
  // 打开编辑器（此时前端手里的 revision 是 rev）
  await chrome.js(`(()=>{document.querySelector('[data-seg="9"]').focus(); return true})()`);
  await press(chrome, F2); await new Promise(r=>setTimeout(r,400));
  await chrome.send("Input.insertText", { text: "本地这一端在编辑" });
  // 另一个「客户端」抢先改第 1 句 —— 直接用 XHR，不经过被劫持的 fetch
  const pre = await chrome.js(`(async()=>{
    const r = await new Promise((res)=>{ const x=new XMLHttpRequest(); x.open('PATCH','/api/tasks/j2-short/segments/0'); x.setRequestHeader('content-type','application/json');
      x.onload=()=>res({status:x.status, body:x.responseText.slice(0,120)}); x.send(JSON.stringify({text:'别的客户端改过的第一句', expected_content_revision: ${rev}})); });
    return r; })()`);
  say(`  另一端抢先保存: ${JSON.stringify(pre)}`);
  await chrome.js(`(()=>{window.__net=[];window.__toasts=[];return true})()`);
  const sb = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='保存'); const r=b.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
  await chrome.clickAt(sb.x, sb.y);
  await new Promise(r=>setTimeout(r,1800));
  const out = await chrome.js(`(()=>({net:window.__net, toasts:window.__toasts, ta:!!document.querySelector('textarea'), taValue:(document.querySelector('textarea')||{}).value, seg9: document.querySelector('[data-seg="9"]')?.textContent.slice(0,26)}))()`);
  say(`  网络: ${JSON.stringify(out.net)}`);
  say(`  提示: ${JSON.stringify(out.toasts)}`);
  say(`  编辑器是否保留=${out.ta}，框里内容=${JSON.stringify(String(out.taValue||'').slice(0,40))}`);
  say(`  第 10 句现在是: ${JSON.stringify(out.seg9)}`);
  await chrome.shot(`${OUT}/edit-conflict.png`);
  // 冲突后有没有「重试 / 用对方的版本」这类出路
  const recovery = await chrome.js(`(()=>{const t=document.querySelector('[role="alert"],[role="status"]'); return t? {text:t.innerText.replace(/\\n+/g,' / '), buttons:[...t.querySelectorAll('button')].map(b=>b.textContent.trim())}:null})()`);
  say(`  冲突提示里的可点按钮: ${JSON.stringify(recovery)}`);
  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-conflict.log`, log.join("\n")); }
