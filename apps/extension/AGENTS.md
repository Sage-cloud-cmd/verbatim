# apps/extension

Chrome MV3 扩展（WXT）。它在用户自己的浏览器里拿到服务器拿不到的东西：YouTube 和 B 站字幕、抖音和小鹅通的独立音频地址，交给 `POST /api/imports`；导入后在视频页面旁边读原文和笔记。

- 入口：在单个视频页面上，点工具栏图标（或 `Alt+Shift+V`）直接开关页内面板；background 按标签页用 `action.setPopup` 关掉这些页面的弹窗。其他页面点图标出弹窗（去连接、打开视频库）。视频页面右侧还有一个悬浮按钮（`content/launcher.ts`）显示状态、点开面板，选项页可以关。
- 页内面板（`content/panel.ts`，closed shadow root）：没连接、查不到、没导入（在面板里「交给 Verbatim」）、已导入（进度、笔记、原文）都在这里。重新转录、生成 / 重新生成笔记走 `retryVideo` / `regenerateNotes`。原文跟随页面视频高亮当前段落；时间戳跳转用 `content/playback.ts` 选出的视频（正在播放的优先，再按屏幕上的面积）。
- 刷新：`lib/refresh.ts` 是唯一依据。页面可见时所有状态都会继续轮询（失败、完成也一样，30 秒），笔记生成中 1.5 秒拿草稿；页面隐藏时不轮询，回到页面或窗口获得焦点时马上刷新。原文按 `transcriptInfo.revision` 重新读，笔记按 `Notes.revision` 重画。
- 所有对 Verbatim 服务器的请求都由 background service worker 发出，带 `Authorization: Bearer <extension token>`；content script 只负责抓取、转发和显示，读不到 `storage.local`（访问级别是 `TRUSTED_CONTEXTS`），也拿不到令牌。面板位置和悬浮按钮开关也经 background 读写（`prefs_get` / `prefs_set`）。
- 页内 UI 只用 `createElement` 和文本节点，从不用 `innerHTML`；只响应 `isTrusted` 的事件。扩展重新加载后旧页面上的脚本会失联，面板提示刷新页面。
- 状态文案集中在 `lib/labels.ts`，任务失败原因用 core 的 `describeJobError`，和网站一致。视觉沿用网站的设计 token（`content/styles.ts`、`ui/base.css`）。
- 和网页的配对走契约里的 `PageToExtension` / `ExtensionToPage`（Verbatim 自己域名上的 content script 中转）。令牌存 `chrome.storage.local`，从不交回给网页。
- 服务器地址可在选项页改；自定义地址时在运行时申请对应的 host 权限。
- 各平台抓取逻辑以旧扩展为准，按需只读查阅：`gh api 'repos/Sage-cloud-cmd/video-transcriber/contents/extension/<file>?ref=f6e7bde' -H 'Accept: application/vnd.github.raw'`（`douyin-inject.js`、`xiaoe-inject.js`、`inject.js`、`content.js`、`bilibili-subtitles.js`、`background.js`）。
- 构建：`bunx wxt build`；在 `chrome://extensions` 加载 `.output/chrome-mv3`。磁盘上的版本变了不等于浏览器里生效，改完要重新加载。
