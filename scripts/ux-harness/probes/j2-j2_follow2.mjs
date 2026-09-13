/** J2-2 精测：拖滚动条被抢回的延迟、滚轮后 5 秒的回抢跳幅。 */
import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT } from "./j2_lib.mjs";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-follow2", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);
  const run = async (label, disturb, seconds=9) => {
    await chrome.js(`(()=>{const v=document.querySelector('video'); v.pause(); v.currentTime=300; return true})()`);
    await new Promise(r=>setTimeout(r,700));
    await chrome.js(`window.__recStart(); document.querySelector('video').play();`);
    await new Promise(r=>setTimeout(r,900));
    await chrome.js(`window.__mark = performance.now()`);
    await disturb();
    await new Promise(r=>setTimeout(r, seconds*1000));
    await chrome.js(`window.__recStop(); document.querySelector('video').pause();`);
    const rec = await chrome.js(`window.__rec`);
    const mark = await chrome.js(`window.__mark`);
    const after = rec.filter(r=>r.t>=mark);
    const base = after[0]?.sc;
    // 干扰造成的跳跃
    let disturbEnd = base, disturbAt = 0;
    for (let i=1;i<after.length;i++){ if (Math.abs(after[i].sc-after[i-1].sc)>150) { disturbEnd = after[i].sc; disturbAt = after[i].t-mark; break; } }
    // 之后第一次「反向大跳」= 跟随抢回
    let steal=null;
    for (let i=1;i<after.length;i++){
      if (after[i].t-mark < disturbAt+40) continue;
      const d = after[i].sc-after[i-1].sc;
      if (Math.abs(d)>60 && Math.sign(d)!==Math.sign(disturbEnd-base||1)) { steal={t:+(after[i].t-mark).toFixed(0), from:after[i-1].sc, to:after[i].sc}; break; }
    }
    // 收敛终点
    const end = after[after.length-1].sc;
    say(`  ${label}: 干扰前 ${base} → 干扰到 ${disturbEnd}（+${disturbAt.toFixed(0)}ms）`);
    say(`     跟随抢回: ${steal? `第 ${steal.t}ms 从 ${steal.from} 跳到 ${steal.to}（${Math.abs(steal.to-steal.from)}px）` : "本窗口内没有单帧大跳"}；${seconds}s 末位置 ${end}`);
    // 打印 0.5s 粒度轨迹
    const trail=[]; let last=-1;
    for (const s of after) { const bucket=Math.floor((s.t-mark)/500); if (bucket!==last) { trail.push(`${bucket*0.5}s:${s.sc}`); last=bucket; } }
    say(`     轨迹 ${trail.join(" ")}`);
  };
  say("## C1' 滚轮向下滚（组件监听 wheel，应让位 5 秒）");
  await run("滚轮 5 格", async () => {
    for (let i=0;i<5;i++){ await chrome.send("Input.dispatchMouseEvent",{type:"mouseWheel",x:260,y:640,deltaX:0,deltaY:220}); await new Promise(r=>setTimeout(r,30)); }
  });
  say("\n## C2' 拖滚动条（不产生 wheel 事件）");
  await run("scrollTop += 1200", async () => { await chrome.js(`window.__scroller.scrollTop += 1200`); });
  say("\n## C3' 键盘 PageDown（焦点在正文）");
  await run("PageDown", async () => {
    await chrome.js(`(()=>{const b=window.__scroller.getBoundingClientRect(); for(const el of document.querySelectorAll('[data-seg]')){for(const r of el.getClientRects()){if(r.top>=b.top+6&&r.bottom<=b.bottom-6){el.focus(); return +el.getAttribute('data-seg')}}} })()`);
    await chrome.send("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"PageDown",code:"PageDown",windowsVirtualKeyCode:34,nativeVirtualKeyCode:34});
    await chrome.send("Input.dispatchKeyEvent",{type:"keyUp",key:"PageDown",code:"PageDown",windowsVirtualKeyCode:34,nativeVirtualKeyCode:34});
  });
  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-follow2.log`, log.join("\n")); }
