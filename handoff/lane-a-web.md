# A 页面（apps/web）

先读根 `AGENTS.md` 和 `apps/web/AGENTS.md`。只改 `apps/web`。

## 目标

对着 `@verbatim/contract` 做出全部页面的结构与交互。视觉稿还没定，样式保持中性、克制，定稿后再换皮。

## 步骤

1. **脚手架**：Vite + React + TanStack Router（文件路由，`@tanstack/router-plugin`）+ TanStack Query。`bunx vite build` 能出产物。
   完成标准：空壳页面能在浏览器打开，`bun run check` 通过。
2. **类型化客户端** `src/api/client.ts`：输入路由名和参数，按 `routes[name]` 的 `method` / `path` / `params` / `query` / `body` 拼请求，按 `response` 解析返回（JSON 用 zod 校验；`file` 触发下载；`empty` 返回 void）；错误统一解析成 `ApiError`。登录相关用 `better-auth/react` 的客户端。
   完成标准：页面代码里没有手写的 `/api/...` 字符串。
3. **开发用假服务器**：在 `apps/web/mock/` 下用 Bun 起一个假 API，返回的每个响应都先用契约 schema 校验，覆盖正常、排队、转录中、失败、无笔记、未配置 LLM 等状态。Vite dev server 代理 `/api` 到它；B 线完成后改成代理到真服务器。
4. **页面**（路由即路径）：
   - `/login`：邮箱加密码登录。未登录访问其他页面跳到这里；登录后回到原页面。
   - `/`：视频库。顶部一个输入框，可以直接粘贴分享文本（服务器会识别里面的链接）。支持本地上传（三步：`createUpload` → `PUT putPath` 带进度和取消 → `createVideo{kind:"upload"}`）。支持搜索，命中结果跳到 `/videos/:id?t=<ms>`。列表显示每个视频的转录和笔记状态（排第几、进度、失败原因加重试）；有进行中的任务时轮询，全部完成后停止轮询。
   - `/videos/:id`：详情。
     - 播放器：B 站用 iframe，YouTube 用 IFrame API，抖音用 open.douyin.com iframe；`media.available` 时用 `/api/videos/:id/media`；以上都不行就给原链接。
     - 转录：用 `groupParagraphs` 分段，点击时间戳跳播放器。
     - 笔记：Markdown 阅读和编辑。保存带 `baseRevision`，收到 409 提示有新版本并可重新载入。可以重新生成。
     - 另外：改标题、删除（带撤销窗口）、导出 md/srt/vtt/txt。
   - `/settings`：
     - 服务商：三栏 `asr_primary` / `asr_backup` / `llm`，每栏的表单包括服务商、接口地址、模型（可「获取模型列表」）、Key，以及测试、保存、删除。进行中只锁当前这一栏，结果显示在本栏。
     - 令牌：列表、新建、删除。新建 MCP 令牌后显示 `<origin>/mcp` 和 DeepTutor 的配置步骤（学习空间 → MCP 服务 → streamableHttp，请求头 `Authorization: Bearer <令牌>`）。
     - 扩展：连接状态和「连接扩展」按钮。
   - `/connect/extension`：先 `verbatim.ping`；扩展在的话，建一个 `extension` 令牌，发 `verbatim.pair`，等 `verbatim.pair_result`。扩展不在时引导安装。
   - `/admin`（仅管理员）：用户列表、新建、停用和启用、重设密码、删除。
5. **边界情况**：会话过期、网络失败、409、429（`limit_reached`）、413 都有明确的提示；手机宽度下可用，不横向滚动。

## 验收

- `bun run check` 全绿；`bunx vite build` 成功。
- 对着假服务器，在真实浏览器里逐页走完上面每个流程，列出已验证和未验证的项。

## 交还

### 结论

A 线步骤 1–5 全部完成，对着假服务器可用。`bun run check` 全绿，`bunx vite build`（在 `apps/web` 下）成功。没有改 `apps/web` 以外的文件，只有 `bun.lock` 因新增依赖变化。

### 做了什么

- **脚手架**：Vite 8 + React 19 + TanStack Router（文件路由，`src/routes/`，生成的 `src/routeTree.gen.ts` 入库）+ TanStack Query 5。无 CSS 框架、无组件库，`src/styles.css` 一份中性样式（CSS 变量、跟随系统明暗）。
- **类型化客户端** `src/api/client.ts`：`api(name, { params, query, body })` 按 `routes[name]` 拼 URL、方法和 JSON 体；`json` 用 zod 校验，`file` 返回 `{ blob, filename }`（`saveFile` 触发下载），`empty` 返回 `undefined`，`stream` 用 `routeUrl()` 拿地址给 `<audio>`。失败统一成 `ApiError { code, status }`：契约错误体取其 code；非契约错误体按状态码回推；502/503/504 与断网都算 `network`。页面里没有手写的 `/api/...`（唯一例外是 Better Auth 客户端的 `basePath`）。
- **登录相关**：`better-auth/react` 的 `signIn.email` / `signOut` / `changePassword`；「我是谁、是不是管理员」用契约的 `me`，不用 `useSession`。
- **假服务器** `apps/web/mock/`：Bun，端口 5311。实现契约全部路由（类型上强制每条都有处理函数）和 Better Auth 的 `sign-in/email`、`sign-out`、`get-session`、`change-password`。每个 JSON 响应先过契约 schema，不符合就 500 并打印差异。模拟 worker（两个槽位、共享队列排位、每人 3 个活动任务上限），覆盖排队、获取音频、转录中、失败、无笔记、未配置 LLM、笔记生成中/失败/过时、媒体可用与过期等状态。
- **页面**：`/login`、`/`（粘贴分享文字提交、三步上传带进度和取消、搜索跳 `?t=`、状态与进度、失败重试、有进行中任务才轮询、分页「加载更多」、删除带 6 秒撤销）、`/videos/:id`（B 站 iframe、YouTube IFrame API、抖音 open.douyin.com iframe、`/media` 音频、原站链接五种播放；转录用 `groupParagraphs` 分段、点时间戳跳转、播放位置高亮；笔记 Markdown 阅读与编辑、`baseRevision` 保存、409 后可「载入最新版本」或「用我的版本覆盖」、重新生成（改过的笔记先确认）、未保存离开拦截；改名、删除、导出 md/srt/vtt/txt）、`/settings`（三栏服务商各自锁定与出结果、获取模型列表、测试、保存、删除；令牌列表/新建/删除，新建 MCP 令牌后给 `<origin>/mcp` 与 DeepTutor 配置步骤；扩展状态与「连接扩展」；账号改密码）、`/connect/extension`、`/admin`（新建、停用/启用、改角色、重设密码、删除）。
- **测试**（都做过突变检查，改坏实现即变红）：`src/api/client.test.ts`（URL 编码与丢弃空查询、缺路径参数报错、方法与 JSON 体、契约错误体、按状态码回推、网关错误算 network、响应不合契约被拒、断网、empty 与 file 的文件名）、`src/lib/shareText.test.ts`（从 B 站/抖音分享文字里取链接）、`mock/app.test.ts`（种子数据全部能过契约；模拟 worker 把新视频走完所有状态且不违反契约）。

### 怎么跑

```bash
cd apps/web
bun run mock            # 假 API，127.0.0.1:5311（MOCK_MAX_UPLOAD_BYTES=5000000 可缩小上传上限测 413 提示）
bunx vite               # 页面，http://localhost:5310，/api 和 /mcp 代理到 5311
bunx vite build         # 产物在 apps/web/dist
```

- 假账号和密码只写在 `apps/web/mock/fixtures.ts`（一个管理员、一个成员、一个已停用账号）。
- 假服务器的「魔法输入」：链接含 `fail` → 下载失败；含 `toolong` → 超时长；上传文件名含 `fail` → 识别失败；服务商 Key 含 `bad` → 鉴权失败、含 `quota` → 额度不足；接口地址含 `timeout` / `unreachable` → 对应失败；模型名不在列表里 → `modelMissing`。
- **接真服务器**：`VERBATIM_API=http://127.0.0.1:<api 端口> bunx vite`，代理目标就换了（见 `vite.config.ts`）。B 线要注意：Better Auth 的 `trustedOrigins` 要包含 `http://localhost:5310`；会话 cookie 走同源代理，不需要跨域设置。生产环境页面与 API 同源部署即可，无需改代码。

### 决定与偏离

- 分享文字里的链接由页面先取出来再提交（见契约变更请求 1）。
- 服务商「获取模型列表」时模型可以没填，页面临时填占位符 `any`（见契约变更请求 2）。
- 播放优先级：平台自带播放器（B 站 / YouTube / 抖音）→ 服务器音频 → 原站链接；两者都有时可一键切到音频（精确跳转）。B 站跳转靠带 `t=` 重载 iframe；抖音不能跳转，点时间戳只提示；YouTube 播放器加载失败或不许嵌入时退回原站链接。旧版的抖音跳转桥按说明不做。
- 删除不弹确认，改为 6 秒撤销窗口；关页面或退出登录时立即发出待删请求（`keepalive`）。
- `/connect/extension`：扩展在且未连接就自动配对；已连接的只给「重新连接」按钮。配对失败或无应答时删掉刚建的令牌，不留无用凭据。没有扩展时给通用的安装步骤（「向站长获取安装包」），因为还没有下载地址。
- 新建用户的角色固定为成员（契约 `CreateUserRequest` 没有 role），建好后在列表里改。
- 详情页宽屏左右两栏（左播放器 + 转录，右笔记），窄屏用「转录 / 笔记」切换；高度够的宽屏上播放器吸顶。
- `apps/web/biome.json`（嵌套配置，`extends: "//"`）只为排除生成的 `routeTree.gen.ts`；嵌套配置的 `includes` 会覆盖根配置，所以里面重新排除了 `node_modules` 和 `dist`。
- `tsconfig.node.json` 覆盖假服务器、测试和 `vite.config.ts`（带 Bun 类型）；`typecheck` 脚本跑两份配置。
- 去掉了 `apps/web/package.json` 的 `exports` 和占位 `src/index.ts`（没人会 import 页面）。新增依赖：`marked`（只用它的词法分析，自己渲染成 React 元素，不注入 HTML；原始 HTML 当文本显示，只放行 http(s)/mailto 链接）和 `@verbatim/core`（workspace）。

### 契约变更请求

1. **`CreateVideoRequest{kind:"url"}` 接受分享文字**：现在是 `url: z.url()`，但说明要求「直接粘贴分享文字，服务器识别里面的链接」，而 MCP 的 `transcribe_video` 已经是 `z.string().min(1).max(2000)`。建议改成 `{ kind: "url", url: z.string().trim().min(1).max(2000) }`，识别统一在服务器的 `recognize` 里做。改了之后页面删掉 `lib/shareText.ts` 直接提交原文。
2. **`listProviderModels` 的请求体不该要求 `model`**：现在复用 `ProviderDraft`，`model` 必填。建议新增 `ProviderModelsRequest = ProviderDraft.omit({ model: true })` 用于这条路由。
3. **写明几处错误码**（页面已按括号里的假设处理）：
   - `getNotes` 在还没有任何笔记时返回什么（假设 `not_found`，页面当作「还没有笔记」）；
   - `regenerateNotes` 在没配 LLM 时的错误码（假设 `validation_failed`；转录未就绪或正在生成时 `conflict`）；
   - `updateUser` / `deleteUser` 停用或删除自己、降级最后一个管理员时的错误码（假设 `conflict`）；
   - `exportVideo` 在转录未就绪时（假设 `conflict`）。
4. **写明 `CreateUploadResponse.putPath` 是同源路径**（如 `/api/uploads/<id>`）。页面只往以 `/` 开头的同源路径 PUT 文件，其它一律拒绝。

### 已验证（内置浏览器，对着假服务器）

- 登录：错误密码、已停用账号、成功后回到原页面；未登录访问任意页跳 `/login?redirect=…`；已登录访问 `/login` 直接跳走；退出；会话在服务器端失效后，下一次操作跳回登录并提示「登录已过期」，重新登录回到原页面。
- 视频库：无链接文字、抖音链接（422 引导用扩展）、B 站分享文字、公开链接、第 4 个任务触发 429 提示；排队位次、获取音频、转录进度条随轮询更新，全部完成后轮询停止（网络请求计数不再增长）；失败显示原因、「去设置」、重试后重新排队；删除后立即隐藏、撤销后恢复且不发 DELETE、不撤销则 6 秒后发出；搜索（输入中显示「搜索中」、高亮、命中跳详情 `?t=` 并滚动高亮对应段落）；「加载更多」；上传（80 MB 走完三步并以文件名作标题、300 MB 中途取消无报错不建视频、超过上限的本地预检提示）；未配置 LLM 的状态与「去配置」。
- 详情：B 站 iframe（加载与改用音频切换）、音频播放器点时间戳精确跳转并高亮播放中的段落、YouTube 真视频 `start=` 与点时间戳跳转后高亮跟随、抖音 iframe 缩放不溢出且点时间戳给出提示、无音频时的说明；失败转录「重新转录」后状态自动走到转录完成和笔记生成完成；笔记编辑保存、另一处改动后保存得到 409 提示并「用我的版本覆盖」成功；改过的笔记重新生成先确认，生成中保留旧版，完成后换新；笔记渲染安全（`<img onerror>` 显示为文字、`javascript:` 链接不生效、`[mm:ss]` 与 `[h:mm:ss]` 可点、表格、任务清单）；改名；导出 SRT 与 Markdown（拦截了实际保存，确认下载文件名来自 `Content-Disposition`）。
- 设置：测试（通过 / 模型不在列表）只锁当前栏且结果显示在本栏；Key 错时获取模型列表报错；获取模型列表后可选；保存后显示 `····<后四位>`；换服务商不填 Key 时拦下；删除 LLM 栏（确认框）；令牌新建（MCP 地址与 DeepTutor 步骤、只显示一次）、同类第 6 个提示上限、删除（确认框）；改密码（两次不一致、当前密码错、成功并改回）。
- `/connect/extension`：无扩展时的安装引导；用页面脚本模拟扩展，自动配对成功、扩展拒绝时提示且删掉刚建的令牌。
- 管理：新建用户、改角色、停用、重设密码（过短被拦）、删除（确认框）、降级最后一个在用管理员时的冲突提示；成员访问 `/admin` 显示无权限、导航不显示「管理」；成员只看到自己的视频。
- 手机宽度 390px：视频库、详情（转录/笔记切换）、设置、管理（表格变卡片）、连接扩展页都没有横向滚动。
- 断网：假服务器停掉后提交链接，提示「连不上服务器」。
- 控制台只有预期的 4xx 请求记录，没有脚本报错或 React 警告。

### 未验证

- 真 API（B 线）、真扩展（D 线）：全部只对着假服务器和页面内模拟的扩展。
- 服务器返回 413 时的上传提示（本地预检已验证；服务器 413 的映射只有单元测试）。
- 真实 B 站 / 抖音视频的嵌入播放（种子里是假的 BV 号和抖音 id，只验证了 iframe 地址、重载和缩放）。
- 暗色模式的实际观感、键盘操作和读屏器。
- 未保存笔记时离开页面的拦截、关页面时 `keepalive` 发出待删请求。
- 走查后调整的两处样式（播放器吸顶只在高度 ≥ 820px 时生效、管理表格操作列）只用 DOM 尺寸确认过，浏览器面板当时被隐藏，没截图复核。
