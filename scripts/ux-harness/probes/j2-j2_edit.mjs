/** J2-6 行内编辑：进入步数、保存反馈、保存后位移/闪烁、Esc、冲突。 */
import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT, press, ESC, F2, ENTER } from "./j2_lib.mjs";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-edit", 1280, 900);
try {
  await detail(chrome, "j2-short");
  await chrome.js(RECORDER);
  await chrome.js(`document.querySelector('video').pause()`);
  await chrome.js(`
    window.__net=[]; window.__toasts=[];
    const of=window.fetch; window.fetch=async (...a)=>{ const t0=performance.now(); const url=String(a[0]); const m=(a[1]&&a[1].method)||'GET';
      const r=await of(...a); window.__net.push({m,url:url.replace(location.origin,''),status:r.status,ms:+(performance.now()-t0).toFixed(1),t:+performance.now().toFixed(1)}); return r; };
    const ot=new MutationObserver(()=>{ for(const t of document.querySelectorAll('[role="status"],[role="alert"]')) { const txt=t.innerText.replace(/\\n+/g,' / ').trim(); if(txt && !window.__toasts.some(x=>x.txt===txt)) window.__toasts.push({txt:txt.slice(0,150), t:+performance.now().toFixed(1)}); } });
    ot.observe(document.body,{subtree:true,childList:true,characterData:true});
    true;`);

  const segBox = async (i) => chrome.js(`(()=>{const el=document.querySelector('[data-seg="${i}"]'); const rs=el.getClientRects(); const r=rs[0]; return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)}})()`);

  say("## Q1 三条进入编辑的路径");
  // 键盘 F2
  await chrome.js(`(()=>{document.querySelector('[data-seg="3"]').focus(); return true})()`);
  await press(chrome, F2); await new Promise(r=>setTimeout(r,400));
  say(`  F2: 编辑器=${await chrome.js(`!!document.querySelector('textarea')`)}（1 步）`);
  await chrome.js(`(()=>{const t=document.querySelector('textarea'); if(t){ t.blur(); } const b=[...document.querySelectorAll('button')].find(x=>/^取消$/.test(x.textContent||'')); if(b) b.click(); return true})()`);
  await new Promise(r=>setTimeout(r,300));
  // 双击
  const b3 = await segBox(3);
  await chrome.send("Input.dispatchMouseEvent",{type:"mouseMoved",...b3});
  for (const c of [1,2]) { await chrome.send("Input.dispatchMouseEvent",{type:"mousePressed",...b3,button:"left",clickCount:c}); await chrome.send("Input.dispatchMouseEvent",{type:"mouseReleased",...b3,button:"left",clickCount:c}); await new Promise(r=>setTimeout(r,25)); }
  await new Promise(r=>setTimeout(r,500));
  say(`  双击: 编辑器=${await chrome.js(`!!document.querySelector('textarea')`)}，同时 ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)}，播放中=${await chrome.js(`!document.querySelector('video').paused`)}（第一次单击已经 seek+起播）`);

  say("\n## Q2 保存");
  const ta = await chrome.js(`(()=>{const t=document.querySelector('textarea'); return t&&{v:t.value, sel:[t.selectionStart,t.selectionEnd]}})()`);
  say(`  编辑框初始: 全选 ${JSON.stringify(ta.sel)} / 内容长度 ${ta.v.length}`);
  await chrome.js(`(()=>{document.querySelector('textarea').focus(); return true})()`);
  await chrome.send("Input.insertText", { text: "这是一句被改过的转录内容（J2 审计）" });
  await new Promise(r=>setTimeout(r,250));
  const sb = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='保存'); if(!b) return null; const r=b.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2), w:Math.round(r.width), h:Math.round(r.height), inView: r.top>0&&r.bottom<innerHeight}})()`);
  say(`  保存按钮: ${JSON.stringify(sb)}`);
  await chrome.js(`(()=>{window.__net=[];window.__toasts=[];window.__t0=performance.now(); window.__states=[]; const el=[...document.querySelectorAll('button')].find(x=>/保存/.test(x.textContent)); window.__btn=el; window.__iv=setInterval(()=>{ window.__states.push({t:+(performance.now()-window.__t0).toFixed(0), label:(window.__btn&&window.__btn.textContent||'').trim().slice(0,10), dis: window.__btn&&window.__btn.disabled, ta: !!document.querySelector('textarea')}); }, 25); return true})()`);
  await chrome.js(`window.__recStart()`);
  await chrome.clickAt(sb.x, sb.y);
  await new Promise(r=>setTimeout(r,1800));
  await chrome.js(`clearInterval(window.__iv); window.__recStop();`);
  const res = await chrome.js(`(()=>({net:window.__net, toasts:window.__toasts, states:window.__states.filter((s,i,a)=>i===0||JSON.stringify(s.label+s.dis+s.ta)!==JSON.stringify(a[i-1].label+a[i-1].dis+a[i-1].ta)), scroll:window.__scroller.scrollTop, commits:document.querySelector('[data-commits]')?.getAttribute('data-commits'), text: document.querySelector('[data-seg="3"]')?.textContent.slice(0,30)}))()`);
  say(`  网络: ${JSON.stringify(res.net)}`);
  say(`  按钮/编辑器状态轨迹: ${JSON.stringify(res.states)}`);
  say(`  toast: ${JSON.stringify(res.toasts)}`);
  say(`  保存后正文第 4 句: ${JSON.stringify(res.text)}`);
  const rec = await chrome.js(`window.__rec`);
  const jumps = rec.filter((r,i)=>i>0 && r.sc!==rec[i-1].sc);
  say(`  保存期间滚动变动 ${jumps.length} 次；最终 scrollTop=${res.scroll}`);
  await chrome.shot(`${OUT}/edit-after-save.png`);

  say("\n## Q3 Esc 取消（已改动 / 未改动）");
  await chrome.js(`(()=>{document.querySelector('[data-seg="5"]').focus(); return true})()`);
  await press(chrome, F2); await new Promise(r=>setTimeout(r,350));
  await press(chrome, ESC); await new Promise(r=>setTimeout(r,300));
  say(`  未改动 Esc → 编辑器还在=${await chrome.js(`!!document.querySelector('textarea')`)}，焦点=${await chrome.js(`document.activeElement.tagName+':'+(document.activeElement.getAttribute('data-seg')||(document.activeElement.textContent||'').trim().slice(0,10))`)}`);
  await chrome.js(`(()=>{document.querySelector('[data-seg="5"]').focus(); return true})()`);
  await press(chrome, F2); await new Promise(r=>setTimeout(r,350));
  await chrome.send("Input.insertText", { text: "临时改动" });
  await new Promise(r=>setTimeout(r,200));
  await press(chrome, ESC); await new Promise(r=>setTimeout(r,350));
  const escState = await chrome.js(`(()=>({ta:!!document.querySelector('textarea'), focus: document.activeElement.tagName+':'+(document.activeElement.textContent||'').trim().slice(0,12), buttons: [...document.querySelectorAll('[class*="editor"] button')].map(b=>b.textContent.trim())}))()`);
  say(`  已改动 Esc → ${JSON.stringify(escState)}（Esc 只是「上膛」，还要再按一次 Enter 才真的放弃）`);
  await press(chrome, ENTER); await new Promise(r=>setTimeout(r,400));
  say(`  再按 Enter → 编辑器还在=${await chrome.js(`!!document.querySelector('textarea')`)}，第 6 句=${await chrome.js(`JSON.stringify(document.querySelector('[data-seg="5"]').textContent.slice(0,20))`)}`);

  say("\n## Q4 冲突（另一个客户端改过同一条任务）");
  // 用 fetch 在页面里伪造一次「别的客户端」的修改：直接调 API 把 content_revision 推高
  await chrome.js(`(async()=>{
    const r = await fetch('/api/tasks/j2-short/segments/0', {method:'PATCH', headers:{'content-type':'application/json'}, body: JSON.stringify({text:'别的客户端改过的第一句', expected_revision: 0})});
    window.__conflictSetup = {status:r.status, body: (await r.text()).slice(0,200)};
    return window.__conflictSetup;
  })()`).then(v=>say(`  预置（另一端改第 1 句）: ${JSON.stringify(v)}`)).catch(e=>say(`  预置失败: ${e.message}`));
  await new Promise(r=>setTimeout(r,300));
  // 页面此刻的 content_revision 已过期（轮询 3 秒才刷新），马上编辑另一句并保存
  await chrome.js(`(()=>{document.querySelector('[data-seg="7"]').focus(); return true})()`);
  await press(chrome, F2); await new Promise(r=>setTimeout(r,350));
  await chrome.send("Input.insertText", { text: "本地这一端的改动" });
  await chrome.js(`(()=>{window.__net=[];window.__toasts=[];return true})()`);
  const sb2 = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='保存'); const r=b.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
  await chrome.clickAt(sb2.x, sb2.y);
  await new Promise(r=>setTimeout(r,1500));
  const conf = await chrome.js(`(()=>({net:window.__net, toasts:window.__toasts, ta:!!document.querySelector('textarea'), taValue: (document.querySelector('textarea')||{}).value}))()`);
  say(`  冲突时: 网络 ${JSON.stringify(conf.net)}`);
  say(`  提示: ${JSON.stringify(conf.toasts)}`);
  say(`  编辑器是否保留 + 内容是否还在: ${conf.ta} / ${JSON.stringify(String(conf.taValue||'').slice(0,30))}`);
  await chrome.shot(`${OUT}/edit-conflict.png`);

  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-edit.log`, log.join("\n")); }
