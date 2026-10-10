# apps/extension

Chrome MV3 扩展（WXT）。它在用户自己的浏览器里拿到服务器拿不到的东西：YouTube 和 B 站字幕、抖音和小鹅通的独立音频地址，交给 `POST /api/imports`；导入后在视频页面旁边读原文和笔记。

- 入口：视频页面右侧的悬浮按钮（`content/launcher.ts`）是主入口。它不等服务器：本机的开关一读到就出现，先写「转文字」，查询回来再换成状态；在还没导入的页面点它，直接提交并打开面板（一次点击），已导入的页面点它打开面板。选项页可以关掉它。点工具栏图标（或 `Alt+Shift+V`）只开关页内面板，不替人提交；background 按标签页用 `action.setPopup` 关掉这些页面的弹窗。其他页面点图标出弹窗（去连接、打开视频库；在放视频但还不支持的页面写「这种页面还不支持」，判断在 `capture/pages.ts` 的 `unsupportedPage`）。
- 页内面板：状态和「什么时候再问服务器」在 `content/session.ts`（不碰 DOM，有测试）；`content/panel.ts`（closed shadow root）只负责画和接收点击。没连接、查不到、没导入、已导入（进度、笔记、原文）都在这里。打开时先用悬浮按钮查到的摘要画出标题和状态，详情、原文、笔记三个请求同时发，各自到了各自画；原文一个请求读完并带上版本号。标签页只在打开面板或换视频时选一次（`content/model.ts` 的 `defaultTab`），之后归人。重新转录、生成 / 重新生成笔记走 `retryVideo` / `regenerateNotes`。原文跟随页面视频高亮当前段落；时间戳跳转用 `content/playback.ts` 选出的视频（正在播放的优先，再按屏幕上的面积）。
- 刷新：`lib/refresh.ts` 是节奏的唯一依据。页面可见时所有状态都会继续轮询（失败、完成也一样，30 秒），笔记生成中 1.5 秒拿草稿；页面隐藏时不轮询，回到页面或窗口获得焦点时马上刷新。原文按版本号重新读（摘要的 `transcriptRevision` 或详情的 `transcriptInfo.revision`，取大的），笔记按 `Notes.revision` 重画。
- 请求都有期限，没有回音不会卡住别的：background 发给服务器的请求在 `lib/api.ts` 里按种类设期限（读 8 秒、整份原文 20 秒、操作 15 秒、导入 30 秒到 10 分钟），到期或连不上标成 `transient`；内容脚本等 background 也有期限（`content/link.ts`，三种结局：`StaleExtension` 要刷新页面、`Dropped` 没人要了、`NoAnswer` 再问一次就好）。读取失败按 `retryDelay` 重试（3、3、6、12、24、30 秒），界面写「连接慢，正在重试」；只有扩展被重新加载才提示刷新页面。
- 换视频和过期的回答：页面每换一个视频 `generation` 加一并中断旧请求（`cancel` 消息让 background 中止发往服务器的读取），每次 `await` 之后都核对；导入或操作结束时 `writes` 加一，之前发出的状态查询回来一律作废重问。background 在 `tabs.onUpdated` 里通知页面地址变了，页面自己每秒检查一次是兜底。
- 所有对 Verbatim 服务器的请求都由 background service worker 发出，带 `Authorization: Bearer <extension token>`；content script 只负责抓取、转发和显示，读不到 `storage.local`（访问级别是 `TRUSTED_CONTEXTS`），也拿不到令牌。面板位置和悬浮按钮开关也经 background 读写（`prefs_get` / `prefs_set`）。
- 页内 UI 只用 `createElement` 和文本节点，从不用 `innerHTML`；只响应 `isTrusted` 的事件。扩展重新加载或更新后旧页面上的脚本会失联：background 注入新的一份接管（见下文 `onInstalled`），接管不了时面板提示刷新页面。
- 状态文案集中在 `lib/labels.ts`，任务失败原因用 core 的 `describeJobError`，和网站一致。视觉沿用网站的设计 token（`content/styles.ts`、`ui/base.css`）。
- 和网页的配对走契约里的 `PageToExtension` / `ExtensionToPage`（Verbatim 自己域名上的 content script 中转）。令牌存 `chrome.storage.local`，从不交回给网页。
- 服务器地址可在选项页改；自定义地址时在运行时申请对应的 host 权限。
- 分发：每次发布 `deploy/pack-extension.ts` 把扩展打成 `/downloads/verbatim-extension-<版本>.zip` 放在网站上，朋友按网站 `/connect/extension` 的向导把 zip 拖进扩展管理页（或解压后「加载未打包的扩展程序」）。manifest 的 `key` 把扩展 ID 固定为 `mhfilfenpgfeapdjdfadbihibncmbhkd`：装新版时原地替换、令牌保留；删掉它，每个文件夹都会变成一个新扩展。上架商店时要去掉 `key`。改了扩展就要升 `package.json` 的版本号，否则朋友收不到更新提示。Chrome 不会自动更新未打包扩展，所以：background 在安装、浏览器启动和每 6 小时（alarm `update-check`）读所配服务器的 `/downloads/extension.json`（契约 `ExtensionRelease`，缺失时是网页 HTML，一律 `safeParse`），判断逻辑在 `lib/update.ts`，结果存 `storage.local` 的 `release`，换服务器重查。有新版本时工具栏图标显示「新」、标题写版本号；弹窗顶部一行、选项页「版本」卡片（可手动检查）、面板底部一行，都指向网站的 `/connect/extension`。弹窗和面板经 `TabState.newVersion` 拿到，选项页用 `update_status` / `update_check`。
- `onInstalled`（`install` 和 `update`）：manifest 里的 content script 不会进已经打开的页面，所以 background 把配对桥注入已打开的 Verbatim 页面、把平台脚本注入已打开的视频页面（`background/install.ts`）。只有 `install` 会把已打开的 `/connect/extension` 标签页切到前面，没有就新开一个，页面自己完成配对；`update` 不打开任何页面。
- 配对桥（`verbatim.content.ts`）同一页面只让最新的一份监听（和平台脚本一样靠全局变量加 DOM 事件让旧的一份退场）；失联的旧桥一律不回话（`content/bridge.ts`）：它回的 `pair_result: false` 会让网页删掉刚建的令牌。
- 导入：`background/import.ts` 编排一次导入（读页面 → 提交 → 报告阶段），面板显示阶段和已等秒数。抖音和小鹅通的音频地址由 MAIN world 的钩子（`capture/hook.ts`）看到后交给内容脚本的中转（`content/media-relay.ts`）：钩子对「看到了详情但没有可用音频」「还没看到」分别回答，中转再区分出「页面里没有钩子」和「地址已经被服务器拒过」；临时签名地址只在内存里，被服务器判为失效的不再交第二次。抖音没有可用地址时改交链接（服务器自己取），小鹅通则按原因提示。字幕导入成功后，面板直接显示刚提交的字幕（按 core 的 `normalizeSegments` 得到服务器存的那一份），不再读回。
- 各平台抓取逻辑以旧扩展为准，按需只读查阅：`gh api 'repos/Sage-cloud-cmd/video-transcriber/contents/extension/<file>?ref=f6e7bde' -H 'Accept: application/vnd.github.raw'`（`douyin-inject.js`、`xiaoe-inject.js`、`inject.js`、`content.js`、`bilibili-subtitles.js`、`background.js`）。
- 构建：`bunx wxt build`；在 `chrome://extensions` 加载 `.output/chrome-mv3`（和网站下载的版本 ID 相同，会互相替换）。Chrome 134 起关掉开发者模式会停用所有未打包扩展。磁盘上的版本变了不等于浏览器里生效，改完要重新加载。
