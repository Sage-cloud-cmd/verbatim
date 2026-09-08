/** J2 补测：焦点在 video 时的原生按键步长、双击进编辑、点句后文字被跟随滚动带走。 */
import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT, press, SPACE, LEFT, RIGHT, ESC } from "./j2_lib.mjs";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-keys3", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);

  say("## J 焦点落在 <video> 上时，按键归谁");
  const setAt = async (t) => { await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); v.currentTime=${t}; return true})()`); await new Promise(r=>setTimeout(r,300)); };
  await chrome.js(`(()=>{document.querySelector('video').focus(); return true})()`);
  await setAt(200);
  await press(chrome, RIGHT); await new Promise(r=>setTimeout(r,350));
  say(`  焦点=video，→ 之后 ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)}（我们承诺 5 秒 → 205）`);
  await setAt(200);
  await press(chrome, LEFT); await new Promise(r=>setTimeout(r,350));
  say(`  焦点=video，← 之后 ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)}（承诺 195）`);
  // 焦点在 body 时的对照
  await chrome.js(`(()=>{document.querySelector('video').blur(); document.body.setAttribute('tabindex','-1'); document.body.focus(); return true})()`);
  await setAt(200);
  await press(chrome, RIGHT); await new Promise(r=>setTimeout(r,350));
  say(`  焦点=body，→ 之后 ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)}（承诺 205）`);
  await setAt(200);
  const before = await chrome.js(`window.__scroller.scrollTop`);
  await press(chrome, SPACE); await new Promise(r=>setTimeout(r,300));
  say(`  焦点=body，空格 → paused=${await chrome.js(`document.querySelector('video').paused`)}；页面是否被空格滚动: ${before} → ${await chrome.js(`window.__scroller.scrollTop`)} / window ${await chrome.js(`window.scrollY`)}`);
  await chrome.js(`(()=>{document.querySelector('video').pause(); return true})()`);

  say("\n## K 双击句子进入编辑（暂停状态下）");
  await setAt(0);
  const s = await chrome.js(`(()=>{const n=[...document.querySelectorAll('[data-seg]')].find(x=>{const r=x.getBoundingClientRect();return r.top>200&&r.bottom<innerHeight-120}); const r=n.getBoundingClientRect(); return {seg:+n.getAttribute('data-seg'), x:Math.round(r.x+20), y:Math.round(r.y+r.height/2)}})()`);
  const dbl = async (x,y) => {
    await chrome.send("Input.dispatchMouseEvent",{type:"mouseMoved",x,y});
    for (const c of [1,2]) {
      await chrome.send("Input.dispatchMouseEvent",{type:"mousePressed",x,y,button:"left",clickCount:c});
      await chrome.send("Input.dispatchMouseEvent",{type:"mouseReleased",x,y,button:"left",clickCount:c});
    }
  };
  await chrome.js(`window.__recStart()`);
  await dbl(s.x, s.y);
  await new Promise(r=>setTimeout(r,700));
  await chrome.js(`window.__recStop()`);
  const rec = await chrome.js(`window.__rec`);
  const scDelta = rec.length? rec[rec.length-1].sc - rec[0].sc : 0;
  say(`  双击句 #${s.seg}: 编辑器=${await chrome.js(`!!document.querySelector('textarea')`)}  ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)}  播放中=${await chrome.js(`!document.querySelector('video').paused`)}  期间滚动位移=${scDelta}px`);
  const ta = await chrome.js(`(()=>{const t=document.querySelector('textarea'); return t? {value:t.value.slice(0,26), selStart:t.selectionStart, selEnd:t.selectionEnd, len:t.value.length}:null})()`);
  say(`  编辑框: ${JSON.stringify(ta)}  → 挂载即全选，任意一键即覆盖整句`);
  if (ta) {
    // Esc 两级
    await press(chrome, ESC); await new Promise(r=>setTimeout(r,250));
    say(`  未改动时按 Esc: 编辑器还在吗=${await chrome.js(`!!document.querySelector('textarea')`)}  焦点=${await chrome.js(`document.activeElement.tagName+':'+(document.activeElement.textContent||'').trim().slice(0,10)`)}`);
  }

  say("\n## L 点句之后正文被跟随滚动带走（连点失准的成因）");
  await setAt(0);
  await chrome.js(`(()=>{const n=[...document.querySelectorAll('[data-seg]')].find(x=>{const r=x.getBoundingClientRect();return r.top>250&&r.bottom<innerHeight-150}); window.__target={seg:+n.getAttribute('data-seg')}; const r=n.getBoundingClientRect(); window.__pt={x:Math.round(r.x+20),y:Math.round(r.y+r.height/2)}; return {seg:window.__target.seg, ...window.__pt}})()`);
  const pt = await chrome.js(`({...window.__pt, seg:window.__target.seg})`);
  await chrome.js(`window.__recStart()`);
  await chrome.clickAt(pt.x, pt.y);
  await new Promise(r=>setTimeout(r,1500));
  await chrome.js(`window.__recStop()`);
  const rec2 = await chrome.js(`window.__rec`);
  const under = await chrome.js(`(()=>{ const el=document.elementFromPoint(${pt.x},${pt.y}); const seg=el&&el.closest&&el.closest('[data-seg]'); return seg? +seg.getAttribute('data-seg'):null })()`);
  say(`  点了 #${pt.seg}（坐标 ${pt.x},${pt.y}）→ 1.5 秒后同一坐标下面的句子是 #${under}`);
  say(`  期间滚动 ${rec2[0].sc} → ${rec2[rec2.length-1].sc}（位移 ${rec2[rec2.length-1].sc - rec2[0].sc}px），播放中=${!rec2[rec2.length-1].paused}`);

  say("\n## L2 连点 5 句（每次 300ms，模拟人手速）");
  await setAt(0);
  await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); return true})()`);
  const list = await chrome.js(`(()=>{const out=[];for(const n of document.querySelectorAll('[data-seg]')){const r=n.getBoundingClientRect(); if(r.top>200&&r.bottom<innerHeight-140&&r.width>60) out.push({seg:+n.getAttribute('data-seg'),x:Math.round(r.x+20),y:Math.round(r.y+r.height/2)}); if(out.length>=5)break;} return out})()`);
  const hitLog = [];
  for (const it of list) {
    const actual = await chrome.js(`(()=>{const el=document.elementFromPoint(${it.x},${it.y}); const seg=el&&el.closest&&el.closest('[data-seg]'); return seg?+seg.getAttribute('data-seg'):null})()`);
    await chrome.clickAt(it.x, it.y);
    await new Promise(r=>setTimeout(r,300));
    const now = await chrome.js(`(()=>{const v=document.querySelector('video'); return +v.currentTime.toFixed(2)})()`);
    hitLog.push(`想点#${it.seg} 实际落在#${actual} → ct=${now}`);
  }
  say("  " + hitLog.join("\n  "));

  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-keys3.log`, log.join("\n")); }
