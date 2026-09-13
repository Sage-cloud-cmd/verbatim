// J3-C：后台任务（202）进度可信度 + 轮询节奏 + 刷新接续
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8854";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j3";
const UID = "7c67b7cdc7074de880f99057cdd46e37";
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const chrome = await Chrome.launch({ name: "j3c", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  // 每次 AI 调用 3 秒 → 分块数 × 3s，能看清进度条
  await chrome.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852/d3000/v1', model:'mock-gpt'})); 'ok'`);
  await chrome.goto(`${BASE}/tasks/probe-long-notes`, "load");
  await sleep(1000);

  chrome.reset_requests();
  await chrome.js(`window.__c={t0:performance.now(), snaps:[]}; 'ok'`);
  await chrome.clickText("生成笔记", { within: '[data-pane-role="aside"]' });

  // 每 500ms 采一次面板文本 + 进度条宽度，共 60 秒
  const timeline = [];
  for (let i = 0; i < 90; i++) {
    const s = await chrome.js(`(()=>{
      const pane=document.querySelector('[data-pane-role="aside"]');
      const bar=pane.querySelector('[role="progressbar"] > *') || pane.querySelector('[class*="progressFill"]');
      const track=pane.querySelector('[role="progressbar"]');
      return {t:Math.round(performance.now()-window.__c.t0),
        text: pane.innerText.split(String.fromCharCode(10)).filter(Boolean).join(' | ').slice(0,180),
        fill: bar? getComputedStyle(bar).width : null,
        aria: track? track.getAttribute('aria-valuenow') : null};
    })()`);
    timeline.push(s);
    if (s.text.includes('句转录生成')) break;
    await sleep(500);
  }
  log("== 后台任务时间轴 ==");
  let prev = null;
  for (const s of timeline) {
    const line = `${s.t}ms aria=${s.aria} fill=${s.fill} || ${s.text.slice(0, 130)}`;
    if (line.replace(/^\d+ms /, '') !== prev) { log(line); prev = line.replace(/^\d+ms /, ''); }
  }
  await chrome.shot(`${OUT}/C-bg-final.png`);
  const reqs = chrome.requests().filter(r => r.url.includes('/api/'));
  const poll = reqs.filter(r => r.url.includes('summary-job'));
  log("\n总 api 请求", reqs.length, "其中 summary-job 轮询", poll.length);
  log("请求序列:", JSON.stringify(reqs.map(r => r.method + ' ' + r.url.replace(BASE, '')).slice(0, 40), null, 0));
  log("console errors:", JSON.stringify(chrome.console_errors()));
} finally {
  await chrome.close();
}
