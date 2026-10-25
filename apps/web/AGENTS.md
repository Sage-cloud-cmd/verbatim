# apps/web

React 单页应用，独立部署为静态文件。

- 所有接口调用经过一个从 `@verbatim/contract` 的 `routes` 推导类型的客户端；登录、登出、改密码用 Better Auth 的客户端。页面里不手写 URL 和响应类型。
- 登录页（`routes/login.tsx`）的卡片有两个面板：登录；登录回 `PASSWORD_TOO_WEAK`（密码对，但本身太好猜，服务端没给登录状态）时换成「先换一个密码」，经 `api/auth.ts` 的 `replaceWeakPassword` 调服务端自己的 `POST /api/auth/replace-weak-password`（不用登录），成功后用新密码走一次正常登录。这个接口失败时页面该怎么办（留在面板、回到登录、话放在哪）在 `api/authErrors.ts`，纯函数、有测试；`api/auth.ts` 一被导入就创建 Better Auth 客户端，测试不要在页面环境（`testing/formPage.ts`）搭好之前导入它，否则之后的页面测试发不出请求。本地看这个面板用 mock 的 `weak@verbatim.test`（密码在 `mock/fixtures.ts`，重启 mock 恢复成弱密码）。
- 唯一的例外是 `src/api/earlyScript.ts`：它被 `vite.config.ts` 写进 `index.html`，HTML 一到就发出这一页最先要的请求（脚本还在下载时），客户端按完全相同的 URL 领走应答（`src/api/early.ts`，每个只领一次，过期或没人要的作废）。改了首屏查询的 URL 或参数，`early.test.ts` 会红，两边一起改。壳、视频库、视频详情三页的代码不拆包（`vite.config.ts` 的 `FIRST_WAVE_ROUTES`），其余页面按需加载。第一批文件里不该有只给少数页面用的东西：改了首屏的依赖后打包到临时目录看一眼 `index.html` 点名的文件（React、TanStack、zod、marked 在 `vendor-*.js`，升级依赖才变名；登录用的 better-auth 只在登录页和点「退出」时加载）。
- 打开网站不等网络，靠下面两样；改首屏、改构建、改登录退出时两样都要顾到。验证要用真实的 Chrome：Claude 桌面应用的内置浏览器注册不了 Service Worker（取 `/sw.js` 的请求发不出去），只能看到「上次的内容」那一半。
  - **Service Worker**（`src/sw/`）。只在生产构建里注册；`vite.config.ts` 把它单独打成根目录的 `/sw.js`（一个文件、没有 import），并把构建号写进 `index.html` 的 `<meta name="verbatim-build">`。它只接两类请求：打开应用的页面（用存着的 `index.html` 立刻回答，同时在后台向服务器要一份来比）和 `/assets/*`（先查缓存，没有才走网络并存下）。`/api`、`/mcp`、`/downloads`、根目录下带扩展名的文件、一切非 GET 请求都不经过它；不是完整的同源 200 不进缓存，HTML 不会被当成构建文件存。这些判断全在 `sw/shell.ts`（纯函数，有测试），`sw/sw.ts` 只照着做。
  - **换版本**：服务器的 `index.html` 构建号变了，worker 先把它点名的首批文件取齐（上一版缓存里有的直接拿），再换上新的 `index.html`，然后通知开着的标签页。这一次打开仍是旧版，下一次打开就是新版；开着的标签页在不打扰人的时候自己刷新一次（`lib/newBuild.ts`：停在视频库时被切到后台，先把列表写进「上次的内容」再刷新，回来时页数和滚动位置都在；视频页、引导页在后台不刷（可能在放、在照着做）；有弹窗或提示、在上传、有没保存的修改、输入框里有字都不刷；点链接换页时从不刷，否则点进视频会变成整页重载、回库丢位置）。缓存按构建号分开，只留当前和上一版，和 `deploy/carry-assets.sh` 在服务器上留的一样多。普通发布不改变 `sw.js` 的内容。
  - **撤回办法（总开关）**：把 `src/sw/switch.ts` 的 `SERVICE_WORKER` 改成 `false`，发布。这一版的 `/sw.js` 换成 `sw/retire.ts`：装过 worker 的浏览器下次访问时取到它，它立刻接管、删掉所有 `verbatim-` 开头的缓存并注销自己，页面也不再注册；之后每个浏览器都回到直接从网络加载。改回 `true` 再发布即恢复。「上次的内容」不受这个开关影响。
  - worker 也会自己退场：服务器回的 `index.html` 是本应用的但没有构建号时（回滚到没有 worker 的旧版本；同一地址换成了开发服务器）。所以本地看过生产构建之后在同一端口起 `vite dev`，刷新两次就回到开发页面。
  - 靠 nginx 的两点（`deploy/nginx.conf` 和线上都满足，改 nginx 时别破坏）：`/sw.js`、`index.html` 以 `Cache-Control: no-cache` 回；`/assets/` 下不存在的文件回 404，不回 `index.html`。
  - **上次的内容**（`src/api/persist.ts`，放在 IndexedDB：`persistStore.ts`）。存：登录的是谁、最近看过的 4 个列表（先后按库页最后显示它的时刻，不按数据更新时间：一个视频变了会同一刻改到所有列表；最后看的那个连同后面最多 2 页、共 3 页（放回的列表打开时、每有视频完成或新加，都要把手里的每一页按顺序重新请求一遍，每页在服务器上都是一次全库列表；别再放宽），其余的只存第一页；放回时每页都要接得上前一页的游标）、分类数量、限额、最近打开的 12 个视频和各自的笔记，合计约 60 万字符以内。启动时先放回、再画第一屏，全部标成过期并立刻重新请求，回来的结果原地替换。只属于一个人：带着用户 id 存，只有服务器在这次访问里确认过是谁的标签页才写；退出、登录失效时清掉；服务器说现在是另一个人，页面里和浏览器里上一个人的内容当即清掉；超过 7 天（会话的寿命）没被确认过的不再使用。放回前按契约逐条校验，旧版本存的、坏掉的那条直接丢。想让首屏新读的查询也秒开，在 `entryOf` 和 `restorable` 里各加一种；令牌、服务商设置、管理页、搜索不许加（转录也不加：按版本号请求的转录浏览器自己的缓存留着），`persist.test.ts` 守着这条线。
- 时间戳格式、跳转链接、段落分组用 `@verbatim/core` 的纯函数，和 MCP、导出保持一致。
- 视觉以用户在 Claude Design 的定稿为准：颜色、材质、动效在 `src/styles/tokens.css`，共用组件样式在 `src/styles/ui.css`，各页自己的样式和页面放在一起。改外观先改变量和共用组件，不在页面里写死颜色。
- 涉及页面、播放器和响应式的改动，在真实浏览器里走一遍主要流程，并分别列出已验证和未验证。
- 扩展安装页 `/connect/extension`：浏览器和系统相关的文案（地址、按钮名、开关位置、步骤）只在 `features/connect/browserGuide.ts` 改；本地调试用 mock 的 `/downloads/extension.json`（`MOCK_EXTENSION_LATEST`），扩展在不在可以在控制台模拟 `verbatim.present` 应答。
- 本地上传先过 `lib/audio/prepare.ts`：超过 50 MB 的 MP4/MOV 在浏览器里只取出 AAC 声音（mediabunny，按需加载，不重新编码）存成 `.m4a` 再传，没有音轨的视频直接拦下；其他格式、编码或任何失败都照旧传原文件。改动后跑 `lib/audio/extract.test.ts`（需要本机 ffmpeg）。
- 手机页 `/mobile`（先讲 DeepTutor，再讲存到手机、直接用 Verbatim）和分享落地页 `/share`（清单的 `share_target`，只确认不自动提交）：系统、浏览器、App 相关的文案只在 `features/mobile/mobileGuide.ts` 改；系统和浏览器的判断在 `lib/browser.ts`（iPad 靠 `maxTouchPoints` 认出），本地用 375px 加改写 `navigator.userAgent` 后站内跳转来看。
- 上传链接页 `/u#<code>`（`features/uploadLink`，在 `_app` 之外、不用登录）：链接码只经 `api/uploadLink.ts` 放进 `x-verbatim-upload-link` 请求头，读到后立刻从地址栏移到本标签页的 sessionStorage；不进 URL、日志和别的接口。本地调试用 mock 启动时打印的三个固定链接（open/used/expired），`POST /api/__mock/upload-link?state=open` 再造一个。
- 设置里的「服务商」是一个厂家下拉菜单，厂家目录只在 `packages/core/src/domain/providers.ts` 的 `VENDORS` 改（网页的菜单和服务端报错里的名字都从它来）。除百炼、硅基流动外，选一个厂家等于存「OpenAI 兼容 + 它的固定地址」，契约和数据库不变；没列出的走「其他（自己填接口地址）」。加厂家前先不带 Key 请求一次 `<地址>/models`，确认回的是接口（401 的 JSON 或列表本身）；只有提供 `/audio/transcriptions` 的才放进语音识别的菜单。
