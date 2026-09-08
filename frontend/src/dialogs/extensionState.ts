/**
 * 扩展连接的纯逻辑：三态判定、文案、消息归约、书签源码。
 *
 * 归约函数（`reduceExtensionMessage`）单独抽出来是因为它是**唯一**决定
 * 「连上没有」的地方，而它的输入来自 `window.postMessage` —— 一条任何页面脚本
 * 都能伪造的通道。判定写在这里，就能用 node --test 把每一种消息形状钉住，
 * 而不必起一个浏览器去点按钮。
 *
 * 安全边界：本模块**不打印、不上报**令牌。`bookmarkletSource` 会把令牌编进
 * 一段 `javascript:` URL，那是它的全部用途，也是令牌唯一允许出现在 DOM 里的
 * 地方（用户显式点了「生成我的书签」之后）。
 */

export type ExtensionState = "absent" | "present" | "paired";

export interface ExtensionFacts {
  present: boolean;
  paired: boolean;
}

export function extensionState(facts: ExtensionFacts): ExtensionState {
  if (facts.paired) return "paired";
  return facts.present ? "present" : "absent";
}

/** 三态文案沿用老页面：短标签给状态条，长句给说明行。 */
export const EXTENSION_COPY: Record<ExtensionState, { label: string; text: string }> = {
  paired: { label: "已连接", text: "扩展已连接，可以在视频页直接导入。" },
  present: { label: "未连接", text: "已检测到扩展，点下面的按钮完成连接。" },
  absent: { label: "未安装", text: "还没检测到扩展。按下面第 1 步安装后刷新本页。" },
};

export const PAIR_TIMEOUT_MS = 2000;

export const NO_ANSWER_MESSAGE =
  "扩展没有回应：请到 chrome://extensions 点 ↻ 重新加载扩展后重试。";
export const NOT_INSTALLED_MESSAGE =
  "没检测到扩展：请到 chrome://extensions 加载或重新加载本项目的 extension 目录，然后刷新本页再点一次。";
export const PAIR_SUCCESS_MESSAGE = "扩展已连接：YouTube、B 站、抖音与小鹅通均可导入";
export const PAIR_FAILED_MESSAGE = "扩展连接失败，请重试";

/** 令牌等同密码这件事必须写在揭示框里，不是写在文档里。 */
export const TOKEN_WARNING = "令牌等同密码，请勿外发。";
export const TOKEN_REGENERATE_NOTE =
  "重新生成会让之前配对的扩展和已拖到书签栏的旧书签立即失效。";

export const BOUNDARY_NOTE =
  "扩展不读取或上传 Cookie，也不下载视频画面。YouTube 没有字幕时会明确结束；抖音与小鹅通只取页面自己的独立音频轨。";

/**
 * 把一条 message 事件的 data 归约成新的事实。
 *
 * 返回 null = 这条消息与扩展无关（页面上还有别的 postMessage 通道：
 * 抖音 / 小鹅通的导入桥接也走同一个 window）。**调用方必须先自己校验
 * `event.source === window`**：这里只看内容，看不见来源。
 */
export function reduceExtensionMessage(
  current: ExtensionFacts,
  data: unknown,
): { facts: ExtensionFacts; answered: boolean; ok: boolean } | null {
  if (!data || typeof data !== "object") return null;
  const type = (data as { type?: unknown }).type;
  if (type === "VT_EXTENSION_PRESENT") {
    // 扩展如实上报它有没有为本站配好令牌，所以刷新页面之后状态依然准确。
    const paired = current.paired || Boolean((data as { paired?: unknown }).paired);
    return { facts: { present: true, paired }, answered: false, ok: paired };
  }
  if (type === "VT_PAIR_RESULT") {
    const ok = Boolean((data as { ok?: unknown }).ok);
    // 配对成功本身就证明扩展在，即使 PRESENT 那条因为时序没被收到。
    return { facts: { present: true, paired: ok }, answered: true, ok };
  }
  return null;
}

/**
 * 备用书签（bookmarklet）源码。从 `static/app.js`（已删除）原样移植。
 *
 * 它在**用户自己的 YouTube 登录态**下读字幕轨再发回本站——服务端全程不出网，
 * 这正是这条通路存在的原因（见 services/transcript_import.py 的抬头）。
 * 压成一行是因为 `javascript:` URL 里不能有换行。
 */
export function bookmarkletSource(token: string, origin: string): string {
  return `javascript:(async()=>{try{
var T=${JSON.stringify(token)},A=${JSON.stringify(`${origin}/api/tasks/transcript-import`)};
if(!location.hostname.match(/(^|\\.)youtube\\.com$/)){alert('请在 YouTube 视频页点这个书签');return}
var v=new URLSearchParams(location.search).get('v');if(!v){alert('这不是视频播放页');return}
var p=window.ytInitialPlayerResponse;
if(!p){var h=await(await fetch(location.href,{credentials:'include'})).text();var m=h.match(/ytInitialPlayerResponse\\s*=\\s*(\\{.+?\\});/);if(m)p=JSON.parse(m[1])}
var t=((((p||{}).captions||{}).playerCaptionsTracklistRenderer||{}).captionTracks)||[];
if(!t.length){alert('这个视频没有可读取字幕；当前版本暂不支持无字幕音频转录');return}
var k=t.filter(function(x){return /^zh/.test(x.languageCode)})[0]||t[0];
var j=await(await fetch(k.baseUrl+'&fmt=json3',{credentials:'include'})).json();
var s=(j.events||[]).filter(function(e){return e.segs}).map(function(e){return{start:(e.tStartMs||0)/1000,end:((e.tStartMs||0)+(e.dDurationMs||0))/1000,text:e.segs.map(function(g){return g.utf8||''}).join('').trim()}}).filter(function(x){return x.text});
if(!s.length){alert('字幕解析结果为空');return}
var r=await fetch(A,{method:'POST',headers:{'Content-Type':'application/json','X-Import-Token':T},body:JSON.stringify({url:'https://www.youtube.com/watch?v='+v,title:(((p||{}).videoDetails||{}).title)||document.title.replace(/ - YouTube$/,''),segments:s})});
var d={};try{d=await r.json()}catch(_){}
alert(r.ok?('已导入 '+s.length+' 句，回工作台查看'):('导入失败：'+(d.detail||r.status)))
}catch(e){alert('出错：'+e.message)}})()`.replace(/\n/g, "");
}
