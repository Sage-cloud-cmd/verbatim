/** J2 补测 v3：坐标必须落在转录滚动区内。双击进编辑 / 点句漂移 / 连点 / 阅读密度。 */
import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT, press, ESC } from "./j2_lib.mjs";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-keys5", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);
  const settle = () => chrome.js(`(async()=>{let last=-1,same=0; for(let i=0;i<120;i++){const s=window.__scroller.scrollTop; if(s===last){same++; if(same>4)return s;} else {same=0;last=s;} await new Promise(r=>setTimeout(r,25));} return last})()`);
  const setAt = async (t) => { await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); v.currentTime=${t}; return true})()`); await new Promise(r=>setTimeout(r,400)); await settle(); await chrome.js(`document.querySelector('video').pause()`); };
  // 只取真正落在滚动区可视矩形内的句子
  const pick = (n=6) => chrome.js(`(()=>{
    const b = window.__scroller.getBoundingClientRect();
    const out=[];
    for (const el of document.querySelectorAll('[data-seg]')) {
      const r = el.getBoundingClientRect();
      if (r.top >= b.top+8 && r.bottom <= b.bottom-8 && r.width>80) out.push({seg:+el.getAttribute('data-seg'), x:Math.round(r.x+25), y:Math.round(r.y+r.height/2)});
      if (out.length>=${n}) break;
    }
    return out })()`);
  const under = async (x,y) => chrome.js(`(()=>{const el=document.elementFromPoint(${x},${y}); const g=el&&el.closest&&el.closest('[data-seg]'); return g?('#'+g.getAttribute('data-seg')):(el?el.tagName+'.'+String(el.className||'').slice(0,24):'null')})()`);

  say("## M 阅读密度（真正可见的句子）");
  for (const [w,h] of [[1280,900],[1024,768]]) {
    await chrome.viewport(w,h); await new Promise(r=>setTimeout(r,700));
    const d = await chrome.js(`(()=>{
      const b=window.__scroller.getBoundingClientRect();
      const vis=[...document.querySelectorAll('[data-seg]')].filter(el=>{const r=el.getBoundingClientRect(); return r.bottom>b.top+1 && r.top<b.bottom-1;});
      const rr=(el)=>el?(({x,y,width,height})=>({y:Math.round(y),h:Math.round(height)}))(el.getBoundingClientRect()):null;
      return { 可见句数: vis.length, 滚动区: rr(window.__scroller), 画面: rr(document.querySelector('video')),
        顶栏: rr(document.querySelector('header')), 面板头: rr(document.querySelector('[class*="panelHead"]')),
        视口高: innerHeight, 正文占比: Math.round(window.__scroller.getBoundingClientRect().height/innerHeight*100)+'%' };
    })()`);
    say(`  ${w}x${h}: ${JSON.stringify(d)}`);
    await chrome.shot(`${OUT}/reading-${w}x${h}.png`);
  }
  await chrome.viewport(1280,900); await new Promise(r=>setTimeout(r,500));

  say("\n## K 双击句子进入编辑");
  await setAt(120);
  let list = await pick();
  const s = list[2];
  say(`  目标 #${s.seg}（${s.x},${s.y}），坐标下确实是 ${await under(s.x,s.y)}`);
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
  const ta = await chrome.js(`(()=>{const t=document.querySelector('textarea'); return t? {value:t.value.slice(0,26), selStart:t.selectionStart, selEnd:t.selectionEnd, len:t.value.length}:null})()`);
  say(`  双击后 编辑器=${!!ta} ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)} 播放中=${await chrome.js(`!document.querySelector('video').paused`)}`);
  say(`  编辑框: ${JSON.stringify(ta)}（selStart=0,selEnd=len ⇒ 挂载即全选）`);
  if (ta) {
    await press(chrome, ESC); await new Promise(r=>setTimeout(r,250));
    say(`  未改动按 Esc → 还在编辑=${await chrome.js(`!!document.querySelector('textarea')`)} 焦点=${await chrome.js(`document.activeElement.tagName+':'+(document.activeElement.getAttribute('data-seg')||(document.activeElement.textContent||'').trim().slice(0,12))`)}`);
  }
  await chrome.js(`document.querySelector('video').pause()`);

  say("\n## L 点一句之后，同一坐标下的句子会不会被换掉");
  await setAt(120);
  list = await pick();
  const p = list[3];
  say(`  点前坐标下 = ${await under(p.x,p.y)}（目标 #${p.seg}）`);
  await chrome.clickAt(p.x, p.y);
  let acc = 0;
  for (const ms of [150, 250, 400, 700]) {
    await new Promise(r=>setTimeout(r, ms)); acc += ms;
    say(`   +${acc}ms 坐标下 = ${await under(p.x,p.y)}  ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)}  scroll=${await chrome.js(`window.__scroller.scrollTop`)}  播放中=${await chrome.js(`!document.querySelector('video').paused`)}`);
  }
  await chrome.js(`document.querySelector('video').pause()`);

  say("\n## L2 连点 5 句（每次 300ms）");
  await setAt(120);
  list = await pick(5);
  const rows=[];
  for (const it of list) {
    const actual = await under(it.x, it.y);
    await chrome.clickAt(it.x, it.y);
    await new Promise(r=>setTimeout(r,300));
    rows.push(`想点 #${it.seg}｜按下瞬间坐标下是 ${actual}｜结果 ct=${await chrome.js(`+document.querySelector('video').currentTime.toFixed(2)`)} scroll=${await chrome.js(`window.__scroller.scrollTop`)}`);
  }
  say("  " + rows.join("\n  "));
  const finalActive = await chrome.js(`(()=>{const a=document.querySelector('[data-seg][data-active="true"]'); return a&&+a.getAttribute('data-seg')})()`);
  say(`  终态高亮 #${finalActive}；最后点的是 #${list[list.length-1].seg}（应 ≈ ${(list[list.length-1].seg*1.2).toFixed(1)}s）`);
  await chrome.js(`document.querySelector('video').pause()`);

  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-keys5.log`, log.join("\n")); }
