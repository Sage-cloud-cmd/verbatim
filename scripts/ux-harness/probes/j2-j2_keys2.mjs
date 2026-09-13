/** J2-3/4 补测：焦点落点对快捷键的影响、连点稳定性、菜单打开延迟。 */
import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT, press, SPACE, LEFT, RIGHT, ENTER, ESC } from "./j2_lib.mjs";
const log = []; const say = (...a)=>{const s=a.join(" ");log.push(s);console.log(s);};

const chrome = await open("j2-keys2", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);
  await chrome.js(`
    window.__ev=[];
    const v=document.querySelector('video');
    for (const n of ['seeking','play','pause']) v.addEventListener(n,()=>window.__ev.push({n,t:+performance.now().toFixed(1),ct:+v.currentTime.toFixed(2)}));
    true;`);
  const clearEv = () => chrome.js(`(()=>{window.__ev=[];return true})()`);

  const focusInfo = () => chrome.js(`(() => { const a=document.activeElement; return a? (a.tagName + (a.getAttribute('data-seg')!=null?('[seg'+a.getAttribute('data-seg')+']'):'') + '/' + (a.getAttribute('aria-label')||a.textContent||'').trim().slice(0,22)) : 'null'; })()`);

  const probeKeys = async (label) => {
    await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); v.currentTime=200; return true})()`);
    await new Promise(r=>setTimeout(r,250));
    await clearEv();
    await press(chrome, SPACE);
    await new Promise(r=>setTimeout(r,300));
    const afterSpace = await chrome.js(`(()=>({paused:document.querySelector('video').paused, ct:+document.querySelector('video').currentTime.toFixed(2)}))()`);
    await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); v.currentTime=200; return true})()`);
    await new Promise(r=>setTimeout(r,200));
    await clearEv();
    await press(chrome, RIGHT);
    await new Promise(r=>setTimeout(r,300));
    const afterRight = await chrome.js(`(()=>({ct:+document.querySelector('video').currentTime.toFixed(2)}))()`);
    say(`  ${label}\n     焦点=${await focusInfo()}  空格→${afterSpace.paused?"仍暂停(无效)":"开始播放(生效)"}  →键→ct=${afterRight.ct}（期望 205）`);
  };

  say("## G 焦点落在哪里，快捷键还灵不灵");
  await chrome.js(`(()=>{ if(document.activeElement && document.activeElement.blur) document.activeElement.blur(); return true })()`);
  await probeKeys("G1 刚进页面 / 焦点在 body");

  // 点播放器旁边的 tab（正文/逐句）
  await chrome.clickText("逐句");
  await new Promise(r=>setTimeout(r,300));
  await probeKeys("G2 刚点过「逐句」tab");
  await chrome.clickText("正文");
  await new Promise(r=>setTimeout(r,400));

  // 点一个段落时间戳
  await chrome.js(`(()=>{const ts=[...document.querySelectorAll('[aria-label^="跳到"]')].find(x=>{const r=x.getBoundingClientRect();return r.top>150&&r.bottom<innerHeight-80}); window.__ts=ts; return !!ts})()`);
  const tsBox = await chrome.js(`(()=>{const r=window.__ts.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)}})()`);
  await chrome.clickAt(tsBox.x, tsBox.y);
  await new Promise(r=>setTimeout(r,400));
  await probeKeys("G3 刚点过段落时间戳");

  // 点一个句子
  const segBox = await chrome.js(`(()=>{const n=[...document.querySelectorAll('[data-seg]')].find(x=>{const r=x.getBoundingClientRect();return r.top>150&&r.bottom<innerHeight-80}); const r=n.getBoundingClientRect(); return {x:Math.round(r.x+20), y:Math.round(r.y+r.height/2), seg:n.getAttribute('data-seg')}})()`);
  await chrome.clickAt(segBox.x, segBox.y);
  await new Promise(r=>setTimeout(r,400));
  await probeKeys(`G4 刚点过句子 #${segBox.seg}`);

  // 点顶栏「专注」按钮再关掉
  say("\n## H 连点同一句 / 连点不同句");
  await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); v.currentTime=0; return true})()`);
  await new Promise(r=>setTimeout(r,250));
  const spots = await chrome.js(`(() => {
    const out=[];
    for (const n of document.querySelectorAll('[data-seg]')) {
      const r=n.getBoundingClientRect();
      if (r.top>150 && r.bottom<innerHeight-90 && r.width>60) out.push({seg:+n.getAttribute('data-seg'), x:Math.round(r.x+20), y:Math.round(r.y+r.height/2)});
      if (out.length>=5) break;
    }
    return out;
  })()`);
  say(`  视野内可点句子: ${spots.map(s=>s.seg).join(",")}`);
  await clearEv();
  for (const s of spots) { await chrome.clickAt(s.x, s.y); await new Promise(r=>setTimeout(r,80)); }
  await new Promise(r=>setTimeout(r,800));
  let ev = await chrome.js(`window.__ev`);
  const fin = await chrome.js(`(()=>{const v=document.querySelector('video'); const a=document.querySelector('[data-seg][data-active="true"]'); return {ct:+v.currentTime.toFixed(2), active:a&&+a.getAttribute('data-seg'), paused:v.paused}})()`);
  say(`  连点 ${spots.length} 句（80ms 间隔）→ seeking ${ev.filter(x=>x.n==='seeking').length} 次，play ${ev.filter(x=>x.n==='play').length} 次`);
  say(`  终态 ct=${fin.ct}s 高亮=${fin.active} 期望 seg=${spots[spots.length-1].seg} (${(spots[spots.length-1].seg*1.2).toFixed(1)}s) → ${fin.active===spots[spots.length-1].seg ? "一致" : "不一致"}`);
  say(`  播放状态: ${fin.paused ? "暂停" : "在播放（seek 会自动起播）"}`);

  // 双击同一句 → 进入编辑？
  say("\n## H2 双击同一句");
  await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); return true})()`);
  const one = spots[1];
  await chrome.send("Input.dispatchMouseEvent", { type:"mouseMoved", x:one.x, y:one.y });
  await chrome.send("Input.dispatchMouseEvent", { type:"mousePressed", x:one.x, y:one.y, button:"left", clickCount:1 });
  await chrome.send("Input.dispatchMouseEvent", { type:"mouseReleased", x:one.x, y:one.y, button:"left", clickCount:1 });
  await new Promise(r=>setTimeout(r,40));
  await chrome.send("Input.dispatchMouseEvent", { type:"mousePressed", x:one.x, y:one.y, button:"left", clickCount:2 });
  await chrome.send("Input.dispatchMouseEvent", { type:"mouseReleased", x:one.x, y:one.y, button:"left", clickCount:2 });
  await new Promise(r=>setTimeout(r,500));
  say(`  双击后: 编辑器打开=${await chrome.js(`!!document.querySelector('textarea')`)}  ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)}  播放中=${await chrome.js(`!document.querySelector('video').paused`)}`);
  await press(chrome, ESC); await new Promise(r=>setTimeout(r,200));
  await chrome.js(`(()=>{document.querySelectorAll('button').forEach(b=>{if(/放弃修改/.test(b.textContent))b.click()}); return true})()`);

  // 菜单打开延迟（精确测）
  say("\n## I ⋯ 菜单与顶栏菜单的打开延迟");
  const menuLatency = async (selector, label) => {
    const b = await chrome.js(`(()=>{const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return null; const r=el.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
    if (!b) { say(`  ${label}: 找不到`); return; }
    await chrome.js(`(()=>{window.__t0=0; window.__mt=null; const o=new MutationObserver(()=>{ if(!window.__mt && document.querySelector('[role="menu"],[role="dialog"]')) window.__mt=performance.now(); }); o.observe(document.body,{childList:true,subtree:true}); window.__mo2=o; return true})()`);
    await chrome.send("Input.dispatchMouseEvent", { type:"mouseMoved", x:b.x, y:b.y });
    await chrome.js(`(()=>{window.__t0=performance.now(); return true})()`);
    await chrome.send("Input.dispatchMouseEvent", { type:"mousePressed", x:b.x, y:b.y, button:"left", clickCount:1 });
    await chrome.send("Input.dispatchMouseEvent", { type:"mouseReleased", x:b.x, y:b.y, button:"left", clickCount:1 });
    await new Promise(r=>setTimeout(r,600));
    const res = await chrome.js(`(()=>{ window.__mo2.disconnect(); const m=document.querySelector('[role="menu"],[role="dialog"]'); const s=m&&getComputedStyle(m); return { dt: window.__mt? +(window.__mt-window.__t0).toFixed(1):null, open: !!m, anim: s&&(s.animationDuration+'/'+s.transitionDuration), items: m? m.querySelectorAll('[role^="menuitem"],button').length : 0 }})()`);
    say(`  ${label}: 从按下到菜单出现 ${res.dt}ms（含往返开销），项数 ${res.items}，动画 ${res.anim}`);
    await press(chrome, ESC);
    await new Promise(r=>setTimeout(r,300));
  };
  await menuLatency('[aria-label*="键盘快捷键"]', "转录 ⋯ 菜单");
  await menuLatency('[aria-label*="换一种语言"]', "翻译语言菜单");

  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally {
  await chrome.close();
  writeFileSync(`${OUT}/j2-keys2.log`, log.join("\n"));
}
