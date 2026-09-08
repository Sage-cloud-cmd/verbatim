/** J2-2 播放跟随：高亮延迟、跟随滚动形态、用户滚动后的让位与恢复。 */
import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT, press, SPACE } from "./j2_lib.mjs";

const log = [];
const say = (...a) => { const s = a.join(" "); log.push(s); console.log(s); };

const chrome = await open("j2-follow", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);

  const meta = await chrome.js(`(() => {
    const v = document.querySelector('video');
    return { dur: v && v.duration, ready: v && v.readyState, scroller: window.__scroller && (window.__scroller.className||window.__scroller.tagName),
      scH: window.__scroller && window.__scroller.scrollHeight, clH: window.__scroller && window.__scroller.clientHeight,
      segs: document.querySelectorAll('[data-seg]').length,
      commits: document.querySelector('[data-commits]')?.getAttribute('data-commits') };
  })()`);
  say("## 环境", JSON.stringify(meta));

  /* ── A. 高亮延迟：从 118.5s 起播 6 秒，采所有边界 ───────────────────── */
  say("\n## A 播放跟随高亮延迟");
  await chrome.js(`(() => { const v=document.querySelector('video'); v.currentTime = 118.5; return true; })()`);
  await new Promise(r => setTimeout(r, 400));
  await chrome.js(`window.__recStart()`);
  await chrome.js(`(() => { const v=document.querySelector('video'); v.play(); return true; })()`);
  await new Promise(r => setTimeout(r, 6000));
  await chrome.js(`(() => { window.__recStop(); document.querySelector('video').pause(); return true; })()`);
  const rec = await chrome.js(`window.__rec`);
  say(`  采样 ${rec.length} 帧，覆盖 ${(rec[rec.length-1].t - rec[0].t).toFixed(0)}ms`);
  // 片段边界：1.2s/条 → 边界在 1.2*k
  const SPAN = 1.2;
  const boundaries = [];
  for (let i = 1; i < rec.length; i++) {
    const a = rec[i-1], b = rec[i];
    if (b.seg !== a.seg && a.seg >= 0 && b.seg >= 0) {
      // 高亮切到 b.seg 的时刻 b.t；该句真正开始的播放时刻 = b.seg*SPAN
      const startCT = b.seg * SPAN;
      // 找到 ct 首次 >= startCT 的采样点
      let cross = null;
      for (let j = 1; j < rec.length; j++) {
        if (rec[j].ct >= startCT && rec[j-1].ct < startCT) { cross = rec[j]; break; }
      }
      if (cross) boundaries.push({ seg: b.seg, highlightAt: b.t, crossAt: cross.t, lag: +(b.t - cross.t).toFixed(1), ct: b.ct, startCT });
    }
  }
  say(`  边界 ${boundaries.length} 次：` + boundaries.map(b => `#${b.seg} 滞后 ${b.lag}ms`).join(" | "));
  const lags = boundaries.map(b => b.lag).filter(v => v >= 0);
  if (lags.length) {
    lags.sort((x,y)=>x-y);
    say(`  滞后：min=${lags[0]}ms  中位=${lags[Math.floor(lags.length/2)]}ms  max=${lags[lags.length-1]}ms  均值=${(lags.reduce((a,b)=>a+b,0)/lags.length).toFixed(1)}ms`);
  }
  // timeupdate 频率
  const cts = rec.filter((r,i)=> i===0 || r.ct !== rec[i-1].ct);
  const gaps = [];
  for (let i=1;i<cts.length;i++) gaps.push(+(cts[i].t - cts[i-1].t).toFixed(0));
  say(`  video.currentTime 变化 ${cts.length} 次，间隔中位 ${gaps.sort((a,b)=>a-b)[Math.floor(gaps.length/2)]}ms（= 位置上报节奏）`);

  /* ── B. 跟随滚动形态 ───────────────────────────────────────────────── */
  say("\n## B 跟随滚动的形态");
  const scrolls = [];
  for (let i=1;i<rec.length;i++) if (rec[i].sc !== rec[i-1].sc) scrolls.push({ t: rec[i].t, from: rec[i-1].sc, to: rec[i].sc, d: rec[i].sc - rec[i-1].sc });
  say(`  6 秒里滚动帧 ${scrolls.length} 次，位移合计 ${scrolls.reduce((a,b)=>a+Math.abs(b.d),0)}px`);
  if (scrolls.length) {
    // 连续小步 = smooth；单帧大跳 = jump
    const big = scrolls.filter(s => Math.abs(s.d) > 40);
    say(`  单帧位移 >40px 的次数 ${big.length}；最大单帧位移 ${Math.max(...scrolls.map(s=>Math.abs(s.d)))}px`);
    say(`  首 12 帧位移: ${scrolls.slice(0,12).map(s=>s.d).join(",")}`);
  } else {
    say(`  没有发生跟随滚动 —— 说明当前高亮句一直落在视野里（block:'nearest' 的效果）`);
  }

  /* ── C. 用户滚动后跟随是否让位 ─────────────────────────────────────── */
  say("\n## C 用户滚动之后");
  const scenario = async (label, disturb) => {
    await chrome.js(`(() => { const v=document.querySelector('video'); v.pause(); v.currentTime = 300; return true; })()`);
    await new Promise(r => setTimeout(r, 300));
    await chrome.js(`window.__recStart()`);
    await chrome.js(`(() => { document.querySelector('video').play(); return true; })()`);
    await new Promise(r => setTimeout(r, 700));
    const before = await chrome.js(`window.__scroller.scrollTop`);
    await disturb();
    const after0 = await chrome.js(`window.__scroller.scrollTop`);
    await new Promise(r => setTimeout(r, 3000));
    const after3 = await chrome.js(`window.__scroller.scrollTop`);
    await new Promise(r => setTimeout(r, 3500));
    const after65 = await chrome.js(`window.__scroller.scrollTop`);
    await chrome.js(`(() => { window.__recStop(); document.querySelector('video').pause(); return true; })()`);
    say(`  ${label}: 干扰前 ${before} → 干扰后 ${after0} → +3s ${after3} → +6.5s ${after65}`);
    return { before, after0, after3, after65 };
  };

  // C1 滚轮（组件监听的正是 wheel）
  await scenario("C1 鼠标滚轮向下 5 次", async () => {
    for (let i = 0; i < 5; i++) {
      await chrome.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 260, y: 620, deltaX: 0, deltaY: 220 });
      await new Promise(r => setTimeout(r, 40));
    }
  });
  // C2 拖滚动条 / 程序化滚动（不产生 wheel 事件）
  await scenario("C2 直接改 scrollTop（等价拖滚动条）", async () => {
    await chrome.js(`(() => { window.__scroller.scrollTop = window.__scroller.scrollTop + 1200; return true; })()`);
  });
  // C3 键盘 PageDown（焦点在句子上）
  await scenario("C3 键盘 PageDown（焦点在正文）", async () => {
    await chrome.js(`(() => { document.querySelector('[data-seg]').focus(); return true; })()`);
    await chrome.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34, nativeVirtualKeyCode: 34 });
    await chrome.send("Input.dispatchKeyEvent", { type: "keyUp", key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34, nativeVirtualKeyCode: 34 });
  });

  /* ── D. 有没有「跟随」开关 ─────────────────────────────────────────── */
  say("\n## D 「跟随」开关的可发现性");
  const controls = await chrome.js(`(() => {
    const all = [...document.querySelectorAll('button,[role="button"],[role="switch"],[role="menuitemcheckbox"]')];
    const named = all.map(el => (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0,40)).filter(Boolean);
    return { count: all.length, hasFollowWord: named.filter(n => /跟随|follow|自动滚/i.test(n)), sample: named.slice(0, 30) };
  })()`);
  say(`  页面上可按元素 ${controls.count} 个；名字里带「跟随/自动滚」的：${JSON.stringify(controls.hasFollowWord)}`);
  say(`  面板头控件样本：${JSON.stringify(controls.sample)}`);

  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
  writeFileSync(`${OUT}/j2-follow-rec.json`, JSON.stringify(rec));
} finally {
  await chrome.close();
  writeFileSync(`${OUT}/j2-follow.log`, log.join("\n"));
}
