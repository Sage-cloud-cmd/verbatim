/** J2：句子命中区（死区）、双击进编辑、点句后漂移、连点。坐标用 getClientRects()。 */
import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT, press, ESC } from "./j2_lib.mjs";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-hit", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);
  const settle = () => chrome.js(`(async()=>{let last=-1,same=0;for(let i=0;i<120;i++){const s=window.__scroller.scrollTop; if(s===last){same++;if(same>4)return s;}else{same=0;last=s;} await new Promise(r=>setTimeout(r,25));} return last})()`);
  const setAt = async (t) => { await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); v.currentTime=${t}; return true})()`); await new Promise(r=>setTimeout(r,400)); await settle(); await chrome.js(`document.querySelector('video').pause()`); };
  const pick = (n=6) => chrome.js(`(()=>{
    const b = window.__scroller.getBoundingClientRect(); const out=[];
    for (const el of document.querySelectorAll('[data-seg]')) {
      for (const r of el.getClientRects()) {
        if (r.top>=b.top+6 && r.bottom<=b.bottom-6 && r.width>60) {
          out.push({seg:+el.getAttribute('data-seg'), x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)});
          break;
        }
      }
      if (out.length>=${n}) break;
    }
    return out })()`);
  const under = (x,y) => chrome.js(`(()=>{const el=document.elementFromPoint(${x},${y}); const g=el&&el.closest&&el.closest('[data-seg]'); return g?('#'+g.getAttribute('data-seg')):(el?el.tagName+'.'+String(el.className||'').slice(0,22):'null')})()`);

  await setAt(120);

  say("## N 段落里的「死区」：点在正文上但点不到任何一句的比例");
  const dead = await chrome.js(`(()=>{
    const b = window.__scroller.getBoundingClientRect();
    let hit=0, miss=0; const missKinds={};
    for (let y = Math.ceil(b.top)+4; y < b.bottom-4; y += 3) {
      for (let x = Math.ceil(b.left)+8; x < b.right-14; x += 6) {
        const el = document.elementFromPoint(x,y);
        if (!el) { miss++; continue; }
        if (el.closest('[data-seg]')) { hit++; continue; }
        if (el.closest('button,[role="button"],a')) { hit++; continue; }
        miss++;
        const k = String(el.className||el.tagName).split(' ')[0].slice(0,24);
        missKinds[k]=(missKinds[k]||0)+1;
      }
    }
    return { hit, miss, deadPct: Math.round(miss/(hit+miss)*100), missKinds };
  })()`);
  say(`  正文滚动区内取样 ${dead.hit+dead.miss} 点：命中可点元素 ${dead.hit}，落空 ${dead.miss}（${dead.deadPct}%）`);
  say(`  落空的落点类型: ${JSON.stringify(dead.missKinds)}`);

  say("\n## K 双击句子进入编辑");
  let list = await pick();
  const s = list[2];
  say(`  目标 #${s.seg}（${s.x},${s.y}）→ 坐标下 ${await under(s.x,s.y)}`);
  const dbl = async (x,y) => {
    await chrome.send("Input.dispatchMouseEvent",{type:"mouseMoved",x,y});
    for (const c of [1,2]) {
      await chrome.send("Input.dispatchMouseEvent",{type:"mousePressed",x,y,button:"left",clickCount:c});
      await chrome.send("Input.dispatchMouseEvent",{type:"mouseReleased",x,y,button:"left",clickCount:c});
      await new Promise(r=>setTimeout(r,30));
    }
  };
  await dbl(s.x, s.y);
  await new Promise(r=>setTimeout(r,700));
  const ta = await chrome.js(`(()=>{const t=document.querySelector('textarea'); return t? {value:t.value.slice(0,24), selStart:t.selectionStart, selEnd:t.selectionEnd, len:t.value.length}:null})()`);
  say(`  双击后 编辑器=${!!ta} ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)} 播放中=${await chrome.js(`!document.querySelector('video').paused`)}`);
  say(`  编辑框: ${JSON.stringify(ta)}`);
  if (ta) {
    await press(chrome, ESC); await new Promise(r=>setTimeout(r,300));
    say(`  未改动按 Esc → 还在编辑=${await chrome.js(`!!document.querySelector('textarea')`)} 焦点=${await chrome.js(`document.activeElement.tagName+':'+(document.activeElement.getAttribute('data-seg')||(document.activeElement.textContent||'').trim().slice(0,14))`)}`);
  }
  await chrome.js(`document.querySelector('video').pause()`);

  say("\n## L 点一句 → 之后同一坐标下的句子");
  await setAt(120);
  list = await pick();
  const p = list[3];
  say(`  点前坐标下 = ${await under(p.x,p.y)}（目标 #${p.seg}）`);
  await chrome.clickAt(p.x, p.y);
  let acc=0;
  for (const ms of [120, 130, 250, 500, 1000]) {
    await new Promise(r=>setTimeout(r,ms)); acc+=ms;
    say(`   +${acc}ms 坐标下=${await under(p.x,p.y)} ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)} scroll=${await chrome.js(`window.__scroller.scrollTop`)} 播放中=${await chrome.js(`!document.querySelector('video').paused`)}`);
  }
  await chrome.js(`document.querySelector('video').pause()`);

  say("\n## L2 连点 5 句（每次 300ms，正常手速）");
  await setAt(120);
  list = await pick(5);
  const rows=[];
  for (const it of list) {
    const actual = await under(it.x,it.y);
    await chrome.clickAt(it.x,it.y);
    await new Promise(r=>setTimeout(r,300));
    rows.push(`想点 #${it.seg}｜按下瞬间该坐标是 ${actual}｜结果 ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)}（该句应为 ${(it.seg*1.2).toFixed(1)}s） scroll=${await chrome.js(`window.__scroller.scrollTop`)}`);
  }
  say("  " + rows.join("\n  "));
  await chrome.js(`document.querySelector('video').pause()`);

  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-hit.log`, log.join("\n")); }
