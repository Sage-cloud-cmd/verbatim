/** J2 补测 v2：滚动稳定后再取坐标。双击进编辑 / 点句后正文漂移 / 连点。 */
import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT, press, ESC } from "./j2_lib.mjs";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-keys4", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);
  const settle = async () => {
    await chrome.js(`(async()=>{let last=-1,same=0; for(let i=0;i<120;i++){ const s=window.__scroller.scrollTop; if(s===last){same++; if(same>4) return s;} else {same=0;last=s;} await new Promise(r=>setTimeout(r,25)); } return last})()`);
  };
  const setAt = async (t) => {
    await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); v.currentTime=${t}; return true})()`);
    await new Promise(r=>setTimeout(r,400)); await settle();
    await chrome.js(`(()=>{document.querySelector('video').pause(); return true})()`);
  };
  const pickSeg = () => chrome.js(`(()=>{
    const out=[]; for(const n of document.querySelectorAll('[data-seg]')){ const r=n.getBoundingClientRect();
      if(r.top>200 && r.bottom<innerHeight-160 && r.width>80) out.push({seg:+n.getAttribute('data-seg'), x:Math.round(r.x+25), y:Math.round(r.y+r.height/2)});
      if(out.length>=6) break; }
    return out })()`);

  say("## K 双击句子进入编辑（暂停 + 滚动已稳定）");
  await setAt(120);
  let list = await pickSeg();
  const s = list[2];
  const dbl = async (x,y) => {
    await chrome.send("Input.dispatchMouseEvent",{type:"mouseMoved",x,y});
    for (const c of [1,2]) {
      await chrome.send("Input.dispatchMouseEvent",{type:"mousePressed",x,y,button:"left",clickCount:c});
      await chrome.send("Input.dispatchMouseEvent",{type:"mouseReleased",x,y,button:"left",clickCount:c});
      await new Promise(r=>setTimeout(r,30));
    }
  };
  const under = async (x,y) => chrome.js(`(()=>{const el=document.elementFromPoint(${x},${y}); const g=el&&el.closest&&el.closest('[data-seg]'); return g?+g.getAttribute('data-seg'):(el?el.tagName:'null')})()`);
  say(`  目标 #${s.seg}，坐标下方确实是 #${await under(s.x,s.y)}`);
  await chrome.js(`window.__recStart()`);
  await dbl(s.x, s.y);
  await new Promise(r=>setTimeout(r,800));
  await chrome.js(`window.__recStop()`);
  const rec = await chrome.js(`window.__rec`);
  say(`  双击后: 编辑器=${await chrome.js(`!!document.querySelector('textarea')`)}  ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)}  播放中=${await chrome.js(`!document.querySelector('video').paused`)}  期间滚动 ${rec[0].sc}→${rec[rec.length-1].sc}`);
  const ta = await chrome.js(`(()=>{const t=document.querySelector('textarea'); return t? {value:t.value.slice(0,26), selStart:t.selectionStart, selEnd:t.selectionEnd, len:t.value.length}:null})()`);
  say(`  编辑框: ${JSON.stringify(ta)}`);
  if (ta) {
    await press(chrome, ESC); await new Promise(r=>setTimeout(r,250));
    say(`  未改动按 Esc → 编辑器还在=${await chrome.js(`!!document.querySelector('textarea')`)} 焦点=${await chrome.js(`document.activeElement.tagName+':'+(document.activeElement.getAttribute('data-seg')||(document.activeElement.textContent||'').trim().slice(0,12))`)}`);
  }

  say("\n## L 点一句之后，同一坐标下的句子会不会被换掉");
  await setAt(120);
  list = await pickSeg();
  const p = list[3];
  say(`  点前坐标下 = #${await under(p.x,p.y)}（目标 #${p.seg}）`);
  await chrome.js(`window.__recStart()`);
  await chrome.clickAt(p.x, p.y);
  for (const ms of [150, 400, 800, 1500]) {
    await new Promise(r=>setTimeout(r, ms === 150 ? 150 : ms - (ms===400?150:(ms===800?400:800))));
    say(`   +${ms}ms 坐标下 = #${await under(p.x,p.y)}  ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)}  scroll=${await chrome.js(`window.__scroller.scrollTop`)}`);
  }
  await chrome.js(`window.__recStop(); document.querySelector('video').pause();`);

  say("\n## L2 连点 5 句（每次 300ms，播放会自动开始）");
  await setAt(120);
  list = await pickSeg();
  const rows = [];
  for (const it of list.slice(0,5)) {
    const actual = await under(it.x, it.y);
    await chrome.clickAt(it.x, it.y);
    await new Promise(r=>setTimeout(r,300));
    rows.push(`想点 #${it.seg}（坐标现在是 #${actual}）→ ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)} scroll=${await chrome.js(`window.__scroller.scrollTop`)}`);
  }
  say("  " + rows.join("\n  "));
  await chrome.js(`document.querySelector('video').pause();`);

  say("\n## M 视口里能读到几句（阅读密度）");
  const density = await chrome.js(`(()=>{
    const vis = [...document.querySelectorAll('[data-seg]')].filter(n=>{const r=n.getBoundingClientRect(); return r.top>=0 && r.bottom<=innerHeight;});
    const sc = window.__scroller.getBoundingClientRect();
    const stage = document.querySelector('video')?.getBoundingClientRect();
    const head = document.querySelector('header')?.getBoundingClientRect();
    return { visibleSentences: vis.length, scroller:{y:Math.round(sc.y),h:Math.round(sc.height)},
      stage: stage&&{y:Math.round(stage.y),h:Math.round(stage.height)}, header: head&&{h:Math.round(head.height)},
      innerH: innerHeight, scrollH: window.__scroller.scrollHeight };
  })()`);
  say(`  ${JSON.stringify(density)}`);
  await chrome.shot(`${OUT}/reading-1280x900.png`);
  await chrome.viewport(1024, 768);
  await new Promise(r=>setTimeout(r,600));
  const density2 = await chrome.js(`(()=>{
    const vis=[...document.querySelectorAll('[data-seg]')].filter(n=>{const r=n.getBoundingClientRect(); return r.top>=0&&r.bottom<=innerHeight;});
    const sc=window.__scroller.getBoundingClientRect(); const stage=document.querySelector('video')?.getBoundingClientRect();
    return { visibleSentences: vis.length, scroller:{y:Math.round(sc.y),h:Math.round(sc.height)}, stage: stage&&{h:Math.round(stage.height)}, innerH: innerHeight };
  })()`);
  say(`  1024x768: ${JSON.stringify(density2)}`);
  await chrome.shot(`${OUT}/reading-1024x768.png`);

  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-keys4.log`, log.join("\n")); }
