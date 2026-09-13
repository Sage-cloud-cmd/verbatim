/** J2-3/4 点句 seek + 快捷键。 */
import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT, press, SPACE, LEFT, RIGHT, ENTER, ESC, F2, DOWN } from "./j2_lib.mjs";

const log = [];
const say = (...a) => { const s = a.join(" "); log.push(s); console.log(s); };

const chrome = await open("j2-seek", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);

  // 事件探针：捕获阶段记录 pointerdown/mousedown/click 的时刻，以及 video 的 seek 事件
  await chrome.js(`
    window.__ev = [];
    const mark = (n) => (e) => window.__ev.push({ n, t: +performance.now().toFixed(1), tag: (e.target.tagName||'')+ (e.target.getAttribute?.('data-seg')!=null?('#seg'+e.target.getAttribute('data-seg')):'') });
    for (const n of ['pointerdown','mousedown','mouseup','click','keydown']) document.addEventListener(n, mark(n), true);
    const v = document.querySelector('video');
    for (const n of ['seeking','seeked','play','pause','timeupdate']) v.addEventListener(n, (e)=>window.__ev.push({n, t:+performance.now().toFixed(1), ct:+v.currentTime.toFixed(3)}));
    // 高亮切换观察
    window.__mo = new MutationObserver((recs)=>{ for(const r of recs){ if(r.attributeName==='data-active' && r.target.getAttribute('data-active')) window.__ev.push({n:'active', t:+performance.now().toFixed(1), seg:r.target.getAttribute('data-seg')}); } });
    window.__mo.observe(document.querySelector('[data-commits]')||document.body, {subtree:true, attributes:true, attributeFilter:['data-active']});
    // 样式变化（按压反馈）观察：记录被点元素的 transform/背景在 pointerdown 后是否变化
    true;
  `);

  const clearEv = () => chrome.js(`(()=>{window.__ev=[];return true})()`);
  const evs = () => chrome.js(`window.__ev`);

  /* ── D 点句子 → seek ─────────────────────────────────────────────── */
  say("## D 点一句 → 跳转");
  await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); v.currentTime=0; return true})()`);
  await new Promise(r=>setTimeout(r,300));
  const box = await chrome.js(`(() => {
    const n = document.querySelector('[data-seg="30"]');
    n.scrollIntoView({block:'center'});
    const r = n.getBoundingClientRect();
    return { x: Math.round(r.x + 20), y: Math.round(r.y + r.height/2), text: n.textContent.slice(0,20) };
  })()`);
  await new Promise(r=>setTimeout(r,400));
  await clearEv();
  await chrome.js(`window.__recStart()`);
  await chrome.clickAt(box.x, box.y);
  await new Promise(r=>setTimeout(r,900));
  await chrome.js(`window.__recStop()`);
  let e = await evs();
  const first = (n) => e.find(x => x.n === n);
  const pd = first('pointerdown'), cl = first('click'), sk = first('seeking'), sd = first('seeked'), ac = first('active');
  say(`  pointerdown@${pd?.t} → click@${cl?.t} (+${cl&&pd?(cl.t-pd.t).toFixed(1):'?'}ms) → seeking@${sk?.t} (+${sk&&pd?(sk.t-pd.t).toFixed(1):'?'}ms) → seeked@${sd?.t} (+${sd&&pd?(sd.t-pd.t).toFixed(1):'?'}ms)`);
  say(`  高亮切换 active@${ac?.t} seg=${ac?.seg} (+${ac&&pd?(ac.t-pd.t).toFixed(1):'?'}ms)`);
  const rec1 = await chrome.js(`window.__rec`);
  const ctChange = rec1.find((r,i)=> i>0 && Math.abs(r.ct - rec1[0].ct) > 0.05);
  say(`  currentTime 首次变化 = 采样第 ${rec1.indexOf(ctChange)} 帧，t=${ctChange?.t}，值 ${ctChange?.ct}s（点击前 ${rec1[0].ct}s）`);

  // 按压反馈：pointerdown 时元素样式变不变
  const pressFeedback = await chrome.js(`(() => {
    const n = document.querySelector('[data-seg="30"]');
    const before = getComputedStyle(n);
    const snap = (s) => ({ bg: s.backgroundColor, tr: s.transform, sh: s.boxShadow, out: s.outlineWidth, col: s.color });
    const b = snap(before);
    n.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
    const a = snap(getComputedStyle(n));
    n.dispatchEvent(new PointerEvent('pointerup', {bubbles:true}));
    // CSS :active 需要真实鼠标状态，这里另外把规则里有没有 :active/:hover 声明列出来
    let rules = [];
    for (const sheet of document.styleSheets) {
      try { for (const r of sheet.cssRules) { if (r.selectorText && /data-seg|sentence/i.test(r.selectorText)) rules.push(r.selectorText); } } catch {}
    }
    return { before: b, after: a, rules: rules.slice(0, 40) };
  })()`);
  say(`  句子相关 CSS 选择器: ${JSON.stringify(pressFeedback.rules)}`);

  // 真实 mousePressed 保持按下时的样式（:active）
  await chrome.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
  await chrome.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 });
  const held = await chrome.js(`(() => { const n=document.querySelector('[data-seg="30"]'); const s=getComputedStyle(n); return {bg:s.backgroundColor, tr:s.transform, sh:s.boxShadow, col:s.color, outline:s.outline}; })()`);
  await chrome.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 });
  const released = await chrome.js(`(() => { const n=document.querySelector('[data-seg="30"]'); const s=getComputedStyle(n); return {bg:s.backgroundColor, tr:s.transform, sh:s.boxShadow, col:s.color}; })()`);
  say(`  按住时样式: ${JSON.stringify(held)}`);
  say(`  松开后样式: ${JSON.stringify(released)}`);

  /* ── D2 连点不同句子 ─────────────────────────────────────────────── */
  say("\n## D2 连点 4 个不同句子（每次间隔 90ms）");
  await clearEv();
  const spots = await chrome.js(`(() => {
    const out = [];
    for (const i of [40, 44, 48, 52]) {
      const n = document.querySelector('[data-seg="'+i+'"]');
      if (!n) continue;
      const r = n.getBoundingClientRect();
      if (r.top < 100 || r.bottom > innerHeight) continue;
      out.push({ i, x: Math.round(r.x+20), y: Math.round(r.y+r.height/2) });
    }
    return out;
  })()`);
  for (const s of spots) { await chrome.clickAt(s.x, s.y); await new Promise(r=>setTimeout(r,90)); }
  await new Promise(r=>setTimeout(r,700));
  e = await evs();
  const seeks = e.filter(x=>x.n==='seeking');
  const actives = e.filter(x=>x.n==='active');
  say(`  点了 ${spots.length} 句（${spots.map(s=>s.i).join(",")}）→ seeking ${seeks.length} 次，目标 ${seeks.map(s=>s.ct).join(",")}`);
  say(`  高亮切换 ${actives.length} 次 → ${actives.map(a=>a.seg).join(",")}`);
  const fin = await chrome.js(`(()=>{const v=document.querySelector('video'); const a=document.querySelector('[data-seg][data-active="true"]'); return {ct:+v.currentTime.toFixed(2), active:a&&a.getAttribute('data-seg')}})()`);
  say(`  终态: currentTime=${fin.ct}s, 高亮 seg=${fin.active}（期望 ${spots[spots.length-1]?.i} → ${(spots[spots.length-1]?.i*1.2).toFixed(1)}s）`);

  /* ── E 时间戳按钮 ────────────────────────────────────────────────── */
  say("\n## E 段落时间戳");
  const tsInfo = await chrome.js(`(() => {
    const t = document.querySelector('[aria-label^="跳到"]');
    if (!t) return null;
    const r = t.getBoundingClientRect();
    return { tag: t.tagName, role: t.getAttribute('role'), tabindex: t.tabIndex, label: t.getAttribute('aria-label'),
      w: Math.round(r.width), h: Math.round(r.height) };
  })()`);
  say(`  时间戳元素: ${JSON.stringify(tsInfo)}`);
  await chrome.js(`(()=>{const v=document.querySelector('video'); v.currentTime=0; return true})()`);
  await new Promise(r=>setTimeout(r,250));
  await clearEv();
  await chrome.js(`(()=>{ const ts=[...document.querySelectorAll('[aria-label^="跳到"]')]; const t=ts.find(x=>{const r=x.getBoundingClientRect(); return r.top>120 && r.bottom<innerHeight-60;}) || ts[0]; t.focus(); window.__tsLabel=t.getAttribute('aria-label'); return true })()`);
  await press(chrome, ENTER);
  await new Promise(r=>setTimeout(r,500));
  e = await evs();
  say(`  Enter 在时间戳上: seeking=${e.filter(x=>x.n==='seeking').length} 次 → ${await chrome.js(`(()=>({label:window.__tsLabel, ct:+document.querySelector('video').currentTime.toFixed(2)}))()`).then(JSON.stringify)}`);
  await clearEv();
  await press(chrome, SPACE);
  await new Promise(r=>setTimeout(r,400));
  e = await evs();
  say(`  空格 在时间戳上: play=${e.filter(x=>x.n==='play').length} seeking=${e.filter(x=>x.n==='seeking').length} click=${e.filter(x=>x.n==='click').length} → paused=${await chrome.js(`document.querySelector('video').paused`)}`);
  await chrome.js(`(()=>{document.querySelector('video').pause(); return true})()`);

  /* ── F 快捷键 ────────────────────────────────────────────────────── */
  say("\n## F 快捷键");
  const shortcut = async (label, keyDef, setup) => {
    if (setup) await setup();
    await chrome.js(`(()=>{const v=document.querySelector('video'); window.__pre={ct:v.currentTime, paused:v.paused, active:(document.querySelector('[data-seg][data-active="true"]')||{}).dataset?.seg}; return true})()`);
    await clearEv();
    const t0 = Date.now();
    await press(chrome, keyDef);
    await new Promise(r=>setTimeout(r,420));
    const post = await chrome.js(`(()=>{const v=document.querySelector('video'); return {ct:+v.currentTime.toFixed(2), paused:v.paused, pre:window.__pre&&{ct:+window.__pre.ct.toFixed(2),paused:window.__pre.paused}, focus: document.activeElement && (document.activeElement.getAttribute('data-seg')||document.activeElement.tagName+(document.activeElement.getAttribute('aria-label')||'')) , editing: !!document.querySelector('textarea')}})()`);
    const ev = await evs();
    say(`  ${label}: ${JSON.stringify(post)}  事件[${ev.filter(x=>['play','pause','seeking'].includes(x.n)).map(x=>x.n).join(",")}]`);
    return post;
  };

  await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); v.currentTime=100; document.body.focus(); return true})()`);
  await new Promise(r=>setTimeout(r,250));
  await shortcut("空格（焦点在 body）", SPACE);
  await shortcut("空格再一次（暂停）", SPACE);
  await shortcut("← 后退", LEFT);
  await shortcut("→ 前进", RIGHT);
  await shortcut("↓（焦点在句子上，期望移动光标）", DOWN, async () => {
    await chrome.js(`(()=>{document.querySelector('[data-seg="30"]').focus(); return true})()`);
  });
  await shortcut("空格（焦点在句子上）", SPACE, async () => {
    await chrome.js(`(()=>{document.querySelector('[data-seg="30"]').focus(); return true})()`);
  });
  await shortcut("Enter（焦点在句子上）", ENTER, async () => {
    await chrome.js(`(()=>{document.querySelector('[data-seg="30"]').focus(); return true})()`);
  });
  await shortcut("F2（焦点在句子上）", F2, async () => {
    await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); document.querySelector('[data-seg="30"]').focus(); return true})()`);
  });
  // 编辑器里按空格 / 方向键
  const inEditor = await chrome.js(`(()=>{ const t=document.querySelector('textarea'); if(!t) return null; t.focus(); return {value:t.value.slice(0,18)} })()`);
  if (inEditor) {
    await shortcut("空格（焦点在编辑框里，应打进文字而不是播放）", SPACE);
    const val = await chrome.js(`(()=>{const t=document.querySelector('textarea'); return t? t.value.slice(0,30):null})()`);
    say(`    编辑框内容: ${JSON.stringify(val)}`);
    await shortcut("←（焦点在编辑框里，应移动光标）", LEFT);
    await press(chrome, ESC);
    await new Promise(r=>setTimeout(r,300));
    say(`    Esc 后还在编辑吗: ${await chrome.js(`!!document.querySelector('textarea')`)}  焦点: ${await chrome.js(`document.activeElement.tagName + ':' + (document.activeElement.getAttribute('data-seg')||document.activeElement.getAttribute('aria-label')||'')`)}`);
  } else {
    say(`    F2 没有打开编辑器（没有 textarea）`);
  }

  // 快捷键清单入口
  say("\n## F2 快捷键提示入口");
  const menuInfo = await chrome.js(`(() => {
    const b = document.querySelector('[aria-label*="键盘快捷键"]');
    return b ? { label: b.getAttribute('aria-label'), visible: b.getBoundingClientRect().width>0 } : null;
  })()`);
  say(`  ⋯ 菜单按钮: ${JSON.stringify(menuInfo)}`);
  if (menuInfo) {
    const t0 = Date.now();
    await chrome.click('[aria-label*="键盘快捷键"]');
    await new Promise(r=>setTimeout(r,350));
    const menu = await chrome.js(`(() => {
      const m = document.querySelector('[role="menu"]');
      if (!m) return null;
      return { text: m.innerText.replace(/\\n+/g,' | ').slice(0,400) };
    })()`);
    say(`  打开耗时 ~${Date.now()-t0}ms；菜单内容: ${JSON.stringify(menu)}`);
    await chrome.shot(`${OUT}/tools-menu.png`);
    await press(chrome, ESC);
  }

  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally {
  await chrome.close();
  writeFileSync(`${OUT}/j2-seek-keys.log`, log.join("\n"));
}
