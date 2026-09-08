/** D批浏览器验收。先准备隔离harness的j2-video/j2-short/j2-fold种子。
 * CDP_PORT=9222 UX_BASE=http://127.0.0.1:8815 UX_OUT=/tmp/d-out node scripts/ux-harness/probes/d-detail.mjs keyboard scroll follow band hit drag mobile resume conflict fold quality
 * 不构建、不启动Chrome；每轮finally销毁自己创建的上下文。
 */
import { Chrome } from '../cdp.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
const BASE = process.env.UX_BASE || 'http://127.0.0.1:8815';
const OUT = process.env.UX_OUT || '/tmp/vt-d-0908-review/out/r2';
if (process.env.CDP_PORT !== '9222')
    throw Error('必须显式指定CDP_PORT=9222');
const url = new URL(BASE);
if (url.hostname !== '127.0.0.1' || !['8814', '8815'].includes(url.port))
    throw Error('只允许隔离服务8814/8815');
if (process.argv.length < 3) throw Error('请指定验收项，完整命令见文件头');
mkdirSync(OUT, { recursive: true });
const wait = ms => new Promise(r => setTimeout(r, ms));
const pageCount = async () => (await (await fetch('http://127.0.0.1:9222/json/list')).json()).length;
const beforePages = await pageCount();
const c = await Chrome.launch({ width: 1280, height: 900 });
const j = s => c.js(s);
const key = async (key, code, vk) => { for (const type of ['keyDown', 'keyUp'])
    await c.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk }); };
const results = {};
const setupScroller = `window.box=(()=>{let e=document.querySelector('[data-seg]');while(e&&e!==document.body){let s=getComputedStyle(e);if(/auto|scroll/.test(s.overflowY)&&e.scrollHeight>e.clientHeight+4)return e;e=e.parentElement;}return document.scrollingElement;})();true;`;
async function reset(task = 'j2-video', mobile = false) {
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 });
    await c.send('Emulation.setEmitTouchEventsForMouse', { enabled: mobile, configuration: 'mobile' });
    await c.viewport(mobile ? 375 : 1280, mobile ? 812 : 900, mobile);
    await j(`(()=>{let v=document.querySelector('video');if(v){v.pause();v.currentTime=0;}})()`);
    await wait(100);
    await j('localStorage.clear();sessionStorage.clear()');
    await c.goto(`${BASE}/tasks/${task}`, '[data-seg]');
    await wait(1100);
    await j(`document.querySelector('video').muted=true;${setupScroller}`);
    for (let n = 0; n < 60 && await j('document.querySelector("video").readyState<2'); n++)
        await wait(50);
    if (await j('document.querySelector("video").readyState<2'))
        throw Error('隔离测试媒体缺失或未就绪，不能采播放读数');
    if (await j('document.visibilityState') !== 'visible')
        throw Error('计时前页面不可见');
}
async function shot(name) { await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }); await c.shot(`${OUT}/${name}.png`); }
const cases = {
    async keyboard() {
        await reset();
        // 插入一层无焦点语义的包装，守住“焦点目标由ref持有、不能依赖parentElement”。
        await j(`(()=>{let root=document.querySelector('[aria-label="转录阅读区"] > div');let wrapper=document.createElement('div');root.replaceWith(wrapper);wrapper.append(root);})()`);
        await c.clickText('逐句');
        await wait(200);
        await key(' ', 'Space', 32);
        await wait(100);
        const playing = await j('!document.querySelector("video").paused');
        await j('document.querySelector("video").pause();document.querySelector("video").currentTime=200');
        await wait(100);
        await key('ArrowRight', 'ArrowRight', 39);
        await wait(100);
        const seconds = await j('document.querySelector("video").currentTime');
        await c.clickText('正文');
        await j(`document.querySelector('[aria-label="转录视图"] button:nth-child(2)').focus()`);
        await key('Enter', 'Enter', 13);
        await wait(100);
        const keyboardFocus = await j('document.activeElement.getAttribute("role")');
        await shot('keyboard');
        return { playing, seconds, keyboardFocus, pass: playing && Math.abs(seconds - 205) < 0.1 && keyboardFocus === 'tab' };
    },
    async scroll() {
        await reset();
        let measurements = [];
        for (const position of [2400, 6500]) {
            await j(`box.scrollTop=${position}`);
            await wait(350);
            let before = await j('box.scrollTop');
            await c.clickText('逐句');
            await wait(200);
            await j('box.scrollTop=900');
            await wait(100);
            await c.clickText('章节');
            await wait(200);
            await c.clickText('正文');
            await wait(600);
            measurements.push({ before, after: await j('box.scrollTop') });
        }
        await shot('scroll');
        return { measurements, pass: measurements.every(x => Math.abs(x.after - x.before) < 1) };
    },
    async follow() {
        await reset();
        await j('document.querySelector("video").currentTime=300');
        await wait(1200);
        // 点一次恢复，将之前的程序化操作让位清掉；随后开启实际播放。
        const back = 'button[aria-label="回到正在播的这一句（快捷键 .）"]';
        if (await j(`!!document.querySelector('${back}')`))
            await c.click(back);
        await j('document.querySelector("video").play()');
        await wait(1800);
        // 真实滚动条拖拽：临时关闭overlay、用CSS明确露出滚动条并仅量其位移。
        await j(`window.scrollStyle=document.createElement('style');scrollStyle.textContent='[aria-label="转录阅读区"]{scrollbar-width:auto;scrollbar-color:auto}[aria-label="转录阅读区"]::-webkit-scrollbar{width:14px}[aria-label="转录阅读区"]::-webkit-scrollbar-thumb{background:#777;min-height:24px}';document.head.append(scrollStyle)`);
        await shot('follow-before-drag');
        const beforeDrag = await j('box.scrollTop');
        const bar = await j(`(()=>{let r=box.getBoundingClientRect();let track=box.clientHeight;let thumb=Math.max(24,track*box.clientHeight/box.scrollHeight);return {x:r.right-7,y:r.top+box.scrollTop/(box.scrollHeight-box.clientHeight)*(track-thumb)+thumb/2,dy:1200/(box.scrollHeight-box.clientHeight)*(track-thumb)}})()`);
        await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bar.x, y: bar.y });
        await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: bar.x, y: bar.y, button: 'left', clickCount: 1 });
        for (let n = 1; n <= 10; n++) {
            await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bar.x, y: bar.y + bar.dy * n / 10, button: 'left', buttons: 1 });
            await wait(16);
        }
        await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: bar.x, y: bar.y + bar.dy, button: 'left', clickCount: 1 });
        const afterDrag = await j('box.scrollTop');
        await wait(1100);
        const after1s = await j('box.scrollTop');
        const visibleButton = await j(`!!document.querySelector('${back}')`);
        await shot('follow-yield');
        if (visibleButton)
            await c.click(back);
        await wait(1000);
        await j('document.querySelector("video").pause()');
        const anchor = await j(`(()=>{let r=document.querySelector('[data-seg][data-active=true]').getBoundingClientRect();let b=box.getBoundingClientRect();return {top:r.top-b.top,ratio:(r.top-b.top)/box.clientHeight,scroll:box.scrollTop}})()`);
        const exactBefore = await j('box.scrollTop');
        await j('box.scrollTop+=1200');
        await wait(1100);
        const exactAfter = await j('box.scrollTop');
        await j('document.activeElement.blur()');
        await key('.', 'Period', 190);
        await wait(1000);
        const dot = await j(`({button:!!document.querySelector('${back}'),ratio:(document.querySelector('[data-seg][data-active=true]').getBoundingClientRect().top-box.getBoundingClientRect().top)/box.clientHeight})`);
        await shot('follow-anchor');
        return { beforeDrag, bar, afterDrag, after1s, visibleButton, anchor, exactBefore, exactAfter, dot, pass: exactAfter === exactBefore + 1200 && afterDrag === after1s && visibleButton && Math.abs(anchor.ratio - 1 / 3) < 0.02 && !dot.button && Math.abs(dot.ratio - 1 / 3) < 0.02 };
    },
    async hit() {
        await reset();
        await j('document.querySelector("video").currentTime=120');
        await wait(1100);
        const grid = await j(`(()=>{let r=box.getBoundingClientRect();let hit=0,miss=0,fallback=0;for(let y=Math.ceil(r.top)+4;y<r.bottom-4;y+=3)for(let x=Math.ceil(r.left)+8;x<r.right-14;x+=6){let e=document.elementFromPoint(x,y);if(e?.closest('[data-seg],button,[role=button],a'))hit++;else if(e?.closest('[data-hit-fallback=sentence]')){hit++;fallback++;}else miss++;}return{hit,miss,fallback,total:hit+miss,ratio:hit/(hit+miss)}})()`);
        // 对空白兜底取真实坐标点击，检查确实发起seek，不能只凭属性算命中。
        const points = await j(`(()=>{let b=box.getBoundingClientRect(),out=[];for(let y=b.top+12;y<b.bottom-12;y+=18)for(let x=b.left+12;x<b.right-20;x+=30){let e=document.elementFromPoint(x,y);if(e?.closest('[data-hit-fallback=sentence]')&&!e.closest('[data-seg]')){out.push({x,y});if(out.length===8)return out;}}return out})()`);
        let clicks = [];
        for (const p of points) {
            await j('document.querySelector("video").pause();window.seekCount=0;document.querySelector("video").addEventListener("seeking",()=>window.seekCount++,{once:true})');
            await c.clickAt(p.x, p.y);
            await wait(80);
            clicks.push(await j('({seek:seekCount,active:document.querySelector("[data-seg][data-active=true]")?.dataset.seg})'));
        }
        await j('document.querySelector("video").pause()');
        await shot('hit');
        return { grid, clicks, pass: grid.ratio >= 0.9 && clicks.every(x => x.seek > 0) };
    },
    async drag() {
        await reset();
        let r = await j(`document.querySelector('[aria-orientation=vertical]').getBoundingClientRect().toJSON()`);
        let x = r.x + r.width / 2, y = r.y + 200;
        await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        let frames = [];
        for (const dx of [-20, -40, -60, -80]) {
            await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx, y, button: 'left', buttons: 1 });
            await wait(35);
            frames.push(await j(`(()=>{let r=document.querySelector('[aria-orientation=vertical]').getBoundingClientRect();return {pointer:${x + dx},center:r.x+r.width/2,error:Math.abs(r.x+r.width/2-${x + dx}),dragging:document.body.classList.contains('vt-resizing')}})()`));
        }
        let beforeUp = await j(`document.querySelector('[aria-orientation=vertical]').getBoundingClientRect().x`);
        await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x - 80, y, button: 'left', clickCount: 1 });
        await wait(400);
        let afterUp = await j(`document.querySelector('[aria-orientation=vertical]').getBoundingClientRect().x`);
        const seam = await j(`(()=>{let e=document.querySelector('[aria-orientation=horizontal]'),r=e.getBoundingClientRect(),p=document.querySelector('[data-pane-role=transcript]').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2,target:p.top+p.height*0.53,parentHeight:p.height}})()`);
        await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: seam.x, y: seam.y });
        await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: seam.x, y: seam.y, button: 'left', clickCount: 1 });
        for (let n = 1; n <= 12; n++) {
            await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: seam.x, y: seam.y + (seam.target - seam.y) * n / 12, button: 'left', buttons: 1 });
            await wait(16);
        }
        await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: seam.x, y: seam.target, button: 'left', clickCount: 1 });
        await wait(100);
        const height = await j(`(()=>{let e=document.querySelector('[aria-orientation=horizontal]');return{height:document.querySelector('video').getBoundingClientRect().height,now:+e.getAttribute('aria-valuenow'),max:+e.getAttribute('aria-valuemax'),saved:Object.keys(localStorage).filter(k=>k.startsWith('vt-player-height:')).map(k=>Number(localStorage.getItem(k)))}})()`);
        await shot('drag');
        return { frames, rebound: afterUp - beforeUp, seam, height, pass: frames.every(x => x.error < 5) && afterUp === beforeUp && height.now === height.max && height.saved.length === 1 && height.saved[0] <= height.max };
    },
    async mobile() {
        await reset('j2-video', true);
        const reading = () => j(`(()=>{let r=document.querySelector('[aria-label="转录阅读区"]').getBoundingClientRect();return{top:r.top,visible:Math.max(0,Math.min(innerHeight,r.bottom)-Math.max(0,r.top)),ratio:Math.max(0,Math.min(innerHeight,r.bottom)-Math.max(0,r.top))/innerHeight,overflow:document.documentElement.scrollWidth-innerWidth,header:document.querySelector('header').getBoundingClientRect().height}})()`);
        const initial = await reading();
        await c.shot(`${OUT}/mobile-initial.png`);
        await j('box.scrollTop=1200');
        await wait(400);
        const scrolled = await reading();
        await c.shot(`${OUT}/mobile-reading.png`);
        // 往上轻滚使顶栏切换重新出现，保持正文远离起点。
        await c.swipe({ x: 180, y: 400 }, { x: 180, y: 520 });
        await wait(250);
        await c.tapText('AI 工作区', { within: 'header' });
        await wait(500);
        const tabTop = await j(`document.querySelector('[role=tablist][aria-label="AI 工作区"]').getBoundingClientRect().top`);
        await c.shot(`${OUT}/mobile-ai.png`);
        await c.swipe({ x: 330, y: 450 }, { x: 50, y: 450 });
        await wait(400);
        const afterLeft = await j(`document.querySelector('[data-pane]').dataset.pane`);
        await c.swipe({ x: 50, y: 450 }, { x: 330, y: 450 });
        await wait(250);
        const afterRight = await j(`document.querySelector('[data-pane]').dataset.pane`);
        const targets = await j(`(()=>{return [...document.querySelectorAll('button,a,[role=separator]')].filter(e=>{let r=e.getBoundingClientRect();return r.width&&r.height&&r.top>=0&&r.bottom<=innerHeight}).map(e=>{let r=e.getBoundingClientRect();return{name:e.getAttribute('aria-label')||e.textContent.trim(),w:r.width,h:r.height}}).filter(r=>r.w<44||r.h<44)})()`);
        return { initial, scrolled, tabTop, afterLeft, afterRight, smallTargets: targets, pass: initial.ratio >= 0.45 && tabTop >= 0 && afterLeft === 'transcript' && afterRight === 'transcript' && initial.overflow === 0 };
    },
    async resume() {
        await reset();
        await j('document.querySelector("video").currentTime=500');
        await wait(300);
        await c.send('Page.reload');
        await wait(1400);
        const restored = await j(`({time:document.querySelector('video').currentTime,hints:[...document.querySelectorAll('[role=status]')].filter(e=>e.textContent.includes('已从')).length})`);
        await shot('resume');
        await c.click('button[aria-label="知道了，收起这条提示"]');
        await wait(200);
        await j('document.querySelector("video").muted=true;document.querySelector("video").play()');
        await wait(700);
        await j('document.querySelector("video").pause()');
        const dismissed = await j(`[...document.querySelectorAll('[role=status]')].filter(e=>e.textContent.includes('已从')).length`);
        await j('document.querySelector("video").currentTime=7');
        await wait(300);
        await c.send('Page.reload');
        await wait(1300);
        const short = await j(`({time:document.querySelector('video').currentTime,hints:[...document.querySelectorAll('[role=status]')].filter(e=>e.textContent.includes('已从')).length})`);
        return { restored, dismissed, short, pass: Math.abs(restored.time - 500) < 1 && restored.hints === 1 && dismissed === 0 && short.time < 1 && short.hints === 0 };
    },
    async conflict() {
        await reset('j2-short');
        await j(`document.querySelector('[data-seg="9"]').focus()`);
        await key('F2', 'F2', 113);
        await wait(200);
        await c.send('Input.insertText', { text: '第2轮冲突恢复草稿' });
        const rev = await j(`fetch('/api/tasks/j2-short').then(r=>r.json()).then(x=>x.content_revision)`);
        const remote = await j(`fetch('/api/tasks/j2-short/segments/0',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({text:'另一端更新'+Date.now(),expected_content_revision:${rev}})}).then(r=>r.status)`);
        c.reset_requests();
        await c.clickText('保存');
        await wait(450);
        const conflict = await j(`({draft:document.querySelector('[data-segment-editor] textarea')?.value,retry:[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='用我的内容再试')})`);
        await shot('conflict');
        await c.clickText('用我的内容再试');
        await wait(450);
        const saved = await j(`fetch('/api/tasks/j2-short').then(r=>r.json()).then(x=>({text:x.segments[9].text,revision:x.content_revision,editor:!!document.querySelector('[data-segment-editor]')}))`);
        const net = c.requests().filter(r => r.url.includes('/api/tasks/j2-short')).map(r => ({ method: r.method, status: r.status, path: new URL(r.url).pathname }));
        return { remote, conflict, saved, net, pass: remote === 200 && conflict.retry && conflict.draft === '第2轮冲突恢复草稿' && saved.text === conflict.draft && !saved.editor && net.some(r => r.status === 409) && net.some(r => r.method === 'GET' && r.status === 200) };
    },
    async fold() {
        await reset();
        const ordinary = await j(`({total:document.querySelectorAll('[data-para]').length,collapsed:document.querySelectorAll('[data-para][data-collapsed=true]').length})`);
        await reset('j2-fold');
        const initial = await j(`(()=>{let p=[...document.querySelectorAll('[data-para][data-collapsed=true]')].at(-1);let e=p?.querySelector('[data-seg]:last-child')||[...p.querySelectorAll('[data-seg]')].at(-1);return{total:document.querySelectorAll('[data-para]').length,collapsed:document.querySelectorAll('[data-para][data-collapsed=true]').length,counts:[...document.querySelectorAll('[data-para]')].map(p=>({count:p.querySelectorAll('[data-seg]').length,collapsed:p.dataset.collapsed==='true'})),key:p.dataset.para,seg:+e.dataset.seg}})()`);
        await j(`document.querySelector('video').currentTime=${initial.seg * 1.2 + 0.1};document.querySelector('video').play()`);
        await wait(1300);
        await j('document.querySelector("video").pause()');
        const end = await j(`(()=>{let p=document.querySelector('[data-para="${initial.key}"]'),e=document.querySelector('[data-seg][data-active=true]'),r=e.getBoundingClientRect(),b=box.getBoundingClientRect();return{collapsed:p.dataset.collapsed==='true',top:r.top-b.top,bottom:r.bottom-b.top,height:box.clientHeight,active:+e.dataset.seg}})()`);
        await shot('fold');
        return { ordinary, initial, end, pass: ordinary.collapsed === 0 && initial.counts.filter(x => x.collapsed).every(x => x.count > 20) && !end.collapsed && end.top >= 0 && end.bottom <= end.height };
    },
    async band() {
        await reset();
        await j('document.querySelector("video").currentTime=120');
        await wait(1100);
        const back = 'button[aria-label="回到正在播的这一句（快捷键 .）"]';
        if (await j(`!!document.querySelector('${back}')`))
            await c.click(back);
        await wait(1000);
        let base = await j('box.scrollTop');
        const inside = await j(`(()=>{let b=box.getBoundingClientRect();return [...document.querySelectorAll('[data-seg]')].map(e=>({seg:+e.dataset.seg,top:(e.getBoundingClientRect().top-b.top)/box.clientHeight,bottom:(e.getBoundingClientRect().bottom-b.top)/box.clientHeight})).find(r=>r.top>0.4&&r.bottom<0.7)})()`);
        await j(`document.querySelector('video').currentTime=${inside.seg * 1.2 + 0.1}`);
        await wait(700);
        const stay = await j('box.scrollTop');
        const outside = await j(`(()=>{let b=box.getBoundingClientRect();return [...document.querySelectorAll('[data-seg]')].map(e=>({seg:+e.dataset.seg,top:(e.getBoundingClientRect().top-b.top)/box.clientHeight})).find(r=>r.top>0.85&&r.top<1.3)})()`);
        await j(`document.querySelector('video').currentTime=${outside.seg * 1.2 + 0.1}`);
        await wait(1200);
        const moved = await j(`({scroll:box.scrollTop,ratio:(document.querySelector('[data-seg][data-active=true]').getBoundingClientRect().top-box.getBoundingClientRect().top)/box.clientHeight})`);
        await shot('band');
        return { base, inside, stay, outside, moved, pass: base === stay && Math.abs(moved.ratio - 1 / 3) < 0.02 };
    },
    async quality() {
        await reset();
        await j('document.querySelector("video").currentTime=118.5');
        await wait(1000);
        await j(`window.frames=[];window.running=true;const tick=()=>{if(!running)return;let v=document.querySelector('video'),e=document.querySelector('[data-seg][data-active=true]');frames.push({t:performance.now(),ct:v.currentTime,seg:e?+e.dataset.seg:-1});requestAnimationFrame(tick)};requestAnimationFrame(tick);document.querySelector('video').play()`);
        await wait(6500);
        await j('window.running=false;document.querySelector("video").pause()');
        const frames = await j('window.frames');
        let lags = [];
        for (let n = 1; n < frames.length; n++) {
            let f = frames[n];
            if (f.seg !== frames[n - 1].seg) {
                let cross = frames.find((r, i) => i > 0 && r.ct >= f.seg * 1.2 && frames[i - 1].ct < f.seg * 1.2);
                if (cross)
                    lags.push(f.t - cross.t);
            }
        }
        lags.sort((a, b) => a - b);
        const median = lags[Math.floor(lags.length / 2)];
        await j('document.querySelector("video").currentTime=120');
        await wait(1000);
        const pick = await j(`(()=>{let b=box.getBoundingClientRect();for(let e of document.querySelectorAll('[data-seg]'))for(let r of e.getClientRects())if(r.top>b.top+60&&r.bottom<b.bottom-30&&r.width>70)return{seg:e.dataset.seg,x:r.x+30,y:r.y+r.height/2,before:e.closest('[data-para]').getBoundingClientRect().y};})()`);
        await c.clickAt(pick.x, pick.y);
        await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
        await wait(400);
        const after = await j(`document.querySelector('[data-seg="${pick.seg}"]').closest('[data-para]').getBoundingClientRect().y`);
        await j('document.querySelector("video").pause();document.querySelector("video").focus();document.querySelector("video").currentTime=200');
        await wait(100);
        await key('ArrowRight', 'ArrowRight', 39);
        await wait(100);
        const videoRight = await j('document.querySelector("video").currentTime');
        await j('document.activeElement.blur()');
        await key(']', 'BracketRight', 221);
        await key(']', 'BracketRight', 221);
        const rate = await j('document.querySelector("video").playbackRate');
        await c.send('Page.reload');
        await wait(1400);
        const persisted = await j('document.querySelector("video").playbackRate');
        await shot('quality');
        return { frameCount: frames.length, lags, median, click: { before: pick.before, after, delta: after - pick.before }, videoRight, rate, persisted, pass: lags.length >= 4 && median < 50 && after === pick.before && Math.abs(videoRight - 205) < 0.1 && rate === 1.5 && persisted === 1.5 };
    },
};
try {
    await c.login('member-active-2@example.test', 'probe-pass-12345', { baseUrl: BASE });
    for (const name of process.argv.slice(2)) {
        try {
            results[name] = await cases[name]();
            console.log(name, JSON.stringify(results[name]));
        }
        catch (e) {
            results[name] = { error: e.message };
            console.log(name, 'ERROR', e.message);
        }
    }
    results.consoleErrors = c.console_errors();
    if (results.consoleErrors.length || Object.values(results).some(x => x?.pass === false || x?.error))
        process.exitCode = 1;
}
finally {
    await c.close();
    results.pages = { before: beforePages, after: await pageCount() };
    writeFileSync(`${OUT}/${process.argv.slice(2).join('-')}.json`, JSON.stringify(results, null, 2));
    console.log('cleanup', JSON.stringify(results.pages), 'errors', JSON.stringify(results.consoleErrors));
}
