# apps/extension

Chrome MV3 扩展（WXT）。它在用户自己的浏览器里拿到服务器拿不到的东西：YouTube 和 B 站字幕、抖音和小鹅通的独立音频地址，交给 `POST /api/imports`；导入后在视频页面旁边读原文和笔记。

- 入口：在单个视频页面上，点工具栏图标（或 `Alt+Shift+V`）直接开关页内面板；background 按标签页用 `action.setPopup` 关掉这些页面的弹窗。其他页面点图标出弹窗（去连接、打开视频库）。视频页面右侧还有一个悬浮按钮（`content/launcher.ts`）显示状态、点开面板，选项页可以关。
- 页内面板（`content/panel.ts`，closed shadow root）：没连接、查不到、没导入（在面板里「交给 Verbatim」）、已导入（进度、笔记、原文）都在这里。重新转录、生成 / 重新生成笔记走 `retryVideo` / `regenerateNotes`。原文跟随页面视频高亮当前段落；时间戳跳转用 `content/playback.ts` 选出的视频（正在播放的优先，再按屏幕上的面积）。
- 刷新：`lib/refresh.ts` 是唯一依据。页面可见时所有状态都会继续轮询（失败、完成也一样，30 秒），笔记生成中 1.5 秒拿草稿；页面隐藏时不轮询，回到页面或窗口获得焦点时马上刷新。原文按 `transcriptInfo.revision` 重新读，笔记按 `Notes.revision` 重画。
- 所有对 Verbatim 服务器的请求都由 background service worker 发出，带 `Authorization: Bearer <extension token>`；content script 只负责抓取、转发和显示，读不到 `storage.local`（访问级别是 `TRUSTED_CONTEXTS`），也拿不到令牌。面板位置和悬浮按钮开关也经 background 读写（`prefs_get` / `prefs_set`）。
- 页内 UI 只用 `createElement` 和文本节点，从不用 `innerHTML`；只响应 `isTrusted` 的事件。扩展重新加载或更新后旧页面上的脚本会失联：background 注入新的一份接管（见下文 `onInstalled`），接管不了时面板提示刷新页面。
- 状态文案集中在 `lib/labels.ts`，任务失败原因用 core 的 `describeJobError`，和网站一致。视觉沿用网站的设计 token（`content/styles.ts`、`ui/base.css`）。
- 和网页的配对走契约里的 `PageToExtension` / `ExtensionToPage`（Verbatim 自己域名上的 content script 中转）。令牌存 `chrome.storage.local`，从不交回给网页。
- 服务器地址可在选项页改；自定义地址时在运行时申请对应的 host 权限。
- 分发：每次发布 `deploy/pack-extension.ts` 把扩展打成 `/downloads/verbatim-extension-<版本>.zip` 放在网站上，朋友按网站 `/connect/extension` 的向导把 zip 拖进扩展管理页（或解压后「加载未打包的扩展程序」）。manifest 的 `key` 把扩展 ID 固定为 `mhfilfenpgfeapdjdfadbihibncmbhkd`：装新版时原地替换、令牌保留；删掉它，每个文件夹都会变成一个新扩展。上架商店时要去掉 `key`。改了扩展就要升 `package.json` 的版本号，否则朋友收不到更新提示。Chrome 不会自动更新未打包扩展，所以：background 在安装、浏览器启动和每 6 小时（alarm `update-check`）读所配服务器的 `/downloads/extension.json`（契约 `ExtensionRelease`，缺失时是网页 HTML，一律 `safeParse`），判断逻辑在 `lib/update.ts`，结果存 `storage.local` 的 `release`，换服务器重查。有新版本时工具栏图标显示「新」、标题写版本号；弹窗顶部一行、选项页「版本」卡片（可手动检查）、面板底部一行，都指向网站的 `/connect/extension`。弹窗和面板经 `TabState.newVersion` 拿到，选项页用 `update_status` / `update_check`。
- `onInstalled`（`install` 和 `update`）：manifest 里的 content script 不会进已经打开的页面，所以 background 把配对桥注入已打开的 Verbatim 页面、把平台脚本注入已打开的视频页面（`background/install.ts`）。只有 `install` 会把已打开的 `/connect/extension` 标签页切到前面，没有就新开一个，页面自己完成配对；`update` 不打开任何页面。
- 配对桥（`verbatim.content.ts`）同一页面只让最新的一份监听（和平台脚本一样靠全局变量加 DOM 事件让旧的一份退场）；失联的旧桥一律不回话（`content/bridge.ts`）：它回的 `pair_result: false` 会让网页删掉刚建的令牌。
- 各平台抓取逻辑以旧扩展为准，按需只读查阅：`gh api 'repos/Sage-cloud-cmd/video-transcriber/contents/extension/<file>?ref=f6e7bde' -H 'Accept: application/vnd.github.raw'`（`douyin-inject.js`、`xiaoe-inject.js`、`inject.js`、`content.js`、`bilibili-subtitles.js`、`background.js`）。
- 构建：`bunx wxt build`；在 `chrome://extensions` 加载 `.output/chrome-mv3`（和网站下载的版本 ID 相同，会互相替换）。Chrome 134 起关掉开发者模式会停用所有未打包扩展。磁盘上的版本变了不等于浏览器里生效，改完要重新加载。
