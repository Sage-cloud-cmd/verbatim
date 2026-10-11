# apps/web

React 单页应用，独立部署为静态文件。

- 所有接口调用经过一个从 `@verbatim/contract` 的 `routes` 推导类型的客户端；登录、登出、改密码用 Better Auth 的客户端。页面里不手写 URL 和响应类型。
- 唯一的例外是 `src/api/earlyScript.ts`：它被 `vite.config.ts` 写进 `index.html`，HTML 一到就发出这一页最先要的请求（脚本还在下载时），客户端按完全相同的 URL 领走应答（`src/api/early.ts`，每个只领一次，过期或没人要的作废）。改了首屏查询的 URL 或参数，`early.test.ts` 会红，两边一起改。壳、视频库、视频详情三页的代码不拆包（`vite.config.ts` 的 `FIRST_WAVE_ROUTES`），其余页面按需加载。第一批文件里不该有只给少数页面用的东西：改了首屏的依赖后打包到临时目录看一眼 `index.html` 点名的文件（React、TanStack、zod、marked 在 `vendor-*.js`，升级依赖才变名；登录用的 better-auth 只在登录页和点「退出」时加载）。
- 时间戳格式、跳转链接、段落分组用 `@verbatim/core` 的纯函数，和 MCP、导出保持一致。
- 视觉以用户在 Claude Design 的定稿为准：颜色、材质、动效在 `src/styles/tokens.css`，共用组件样式在 `src/styles/ui.css`，各页自己的样式和页面放在一起。改外观先改变量和共用组件，不在页面里写死颜色。
- 涉及页面、播放器和响应式的改动，在真实浏览器里走一遍主要流程，并分别列出已验证和未验证。
- 扩展安装页 `/connect/extension`：浏览器和系统相关的文案（地址、按钮名、开关位置、步骤）只在 `features/connect/browserGuide.ts` 改；本地调试用 mock 的 `/downloads/extension.json`（`MOCK_EXTENSION_LATEST`），扩展在不在可以在控制台模拟 `verbatim.present` 应答。
- 本地上传先过 `lib/audio/prepare.ts`：超过 50 MB 的 MP4/MOV 在浏览器里只取出 AAC 声音（mediabunny，按需加载，不重新编码）存成 `.m4a` 再传，没有音轨的视频直接拦下；其他格式、编码或任何失败都照旧传原文件。改动后跑 `lib/audio/extract.test.ts`（需要本机 ffmpeg）。
- 手机页 `/mobile`（先讲 DeepTutor，再讲存到手机、直接用 Verbatim）和分享落地页 `/share`（清单的 `share_target`，只确认不自动提交）：系统、浏览器、App 相关的文案只在 `features/mobile/mobileGuide.ts` 改；系统和浏览器的判断在 `lib/browser.ts`（iPad 靠 `maxTouchPoints` 认出），本地用 375px 加改写 `navigator.userAgent` 后站内跳转来看。
- 上传链接页 `/u#<code>`（`features/uploadLink`，在 `_app` 之外、不用登录）：链接码只经 `api/uploadLink.ts` 放进 `x-verbatim-upload-link` 请求头，读到后立刻从地址栏移到本标签页的 sessionStorage；不进 URL、日志和别的接口。本地调试用 mock 启动时打印的三个固定链接（open/used/expired），`POST /api/__mock/upload-link?state=open` 再造一个。
- 设置里的「服务商」是一个厂家下拉菜单，厂家目录只在 `packages/core/src/domain/providers.ts` 的 `VENDORS` 改（网页的菜单和服务端报错里的名字都从它来）。除百炼、硅基流动外，选一个厂家等于存「OpenAI 兼容 + 它的固定地址」，契约和数据库不变；没列出的走「其他（自己填接口地址）」。加厂家前先不带 Key 请求一次 `<地址>/models`，确认回的是接口（401 的 JSON 或列表本身）；只有提供 `/audio/transcriptions` 的才放进语音识别的菜单。
