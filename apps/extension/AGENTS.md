# apps/extension

Chrome MV3 扩展（WXT）。它在用户自己的浏览器里拿到服务器拿不到的东西：YouTube 和 B 站字幕、抖音和小鹅通的独立音频地址，交给 `POST /api/imports`。

- 所有对 Verbatim 服务器的请求都由 background service worker 发出，带 `Authorization: Bearer <extension token>`；content script 只负责抓取和转发。
- 和网页的配对走契约里的 `PageToExtension` / `ExtensionToPage`（Verbatim 自己域名上的 content script 中转）。令牌存 `chrome.storage.local`，从不交回给网页。
- 服务器地址可在选项页改；自定义地址时在运行时申请对应的 host 权限。
- 各平台抓取逻辑以旧扩展为准，按需只读查阅：`gh api 'repos/Sage-cloud-cmd/video-transcriber/contents/extension/<file>?ref=f6e7bde' -H 'Accept: application/vnd.github.raw'`（`douyin-inject.js`、`xiaoe-inject.js`、`inject.js`、`content.js`、`bilibili-subtitles.js`、`background.js`）。
- 构建：`bunx wxt build`；在 `chrome://extensions` 加载 `.output/chrome-mv3`。磁盘上的版本变了不等于浏览器里生效，改完要重新加载。
