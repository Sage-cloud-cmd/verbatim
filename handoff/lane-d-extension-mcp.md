# D 扩展与 MCP（apps/extension、apps/api/src/mcp）

先读根 `AGENTS.md` 和 `apps/extension/AGENTS.md`。只改 `apps/extension` 和 `apps/api/src/mcp`。

## 目标

两部分：
- **MCP**：让 DeepTutor 等 AI 工具通过 `/mcp` 用上每个人自己的视频库。
- **扩展**：把浏览器里才拿得到的字幕和音频地址交给服务器。

两部分都对着契约和端口开发：MCP 用假 `Library` 测试，扩展用契约校验过的假响应，不等 B 线。

## MCP（`apps/api/src/mcp/index.ts`，保持导出签名 `mcpEndpoint(deps)` 不变）

1. 用 `@modelcontextprotocol/server` 的 `createMcpHandler`，服务器名和说明取契约里的 `mcpServer`。按 `mcpTools` 注册 6 个工具：`inputSchema` / `outputSchema` 直接用契约的 zod。每个工具同时返回 `structuredContent` 和中文 Markdown 文本。
2. **鉴权**：只接受 `Authorization: Bearer <mcp 令牌>`，通过 `deps.tokens.userForToken("mcp", …)` 解析。失败返回 401 并带 `WWW-Authenticate: Bearer`。每人每分钟最多 120 次。
3. **兼容 DeepTutor 1.6.12**：它现在对旧服务器用的是无状态、JSON 响应的 streamable HTTP。保持无状态；不拒绝旧版本协议；需要时开启 JSON 响应模式。能不能连上，以第 2 阶段实际联调为准，这里先在交还里写清楚做了哪些兼容处理。
4. **文本输出**（沿用旧版对模型友好的写法，时间戳和链接用 `@verbatim/core` 的 `formatTimestamp` / `timestampLink`）：
   - `list_videos`：「最近的 N 个视频（新的在前）：」，每条一行：标题、平台、状态、时长、有没有笔记、`video_id`、详情链接 `${publicOrigin}/videos/<id>`。
   - `search_videos`：按视频分组，每处命中一行 `- [mm:ss](链接) 片段`。没有命中时明确说没找到。
   - `transcribe_video`：说明是新提交还是复用，给出 `video_id` 和状态。抖音、小鹅通、YouTube 链接返回的错误要引导用户去用扩展。
   - `get_video_status`：状态、进度、排队位次、失败原因。
   - `get_video_notes`：转录没就绪时明确说还没好；就绪时输出标题和笔记，笔记里的 `[mm:ss]` 转成链接。
   - `get_transcript`：用 `groupParagraphs` 分段，从 `from_seconds` 开始，累计接近 `max_chars` 就停。每页至少前进一段，`next_from_seconds` 永远大于本页起点。末尾写「（已到结尾）」或「下一页：from_seconds=…」。
5. **错误**：`DomainError` 转成工具错误结果，文字说明原因；不暴露内部细节。

## 扩展（WXT，MV3）

1. **脚手架与权限**：权限只有 `storage`、`scripting`、`activeTab`、`alarms`；host 权限包括各平台主机、生产服务器地址和 `http://localhost/*`。可选 host 权限 `https://*/*` 用于自定义服务器地址。
2. **配对**：
   - Verbatim 域名上的 content script 实现契约的 `PageToExtension` / `ExtensionToPage`：回应 `verbatim.ping`，收到 `verbatim.pair` 后把令牌交给 background 保存，再回 `verbatim.pair_result`。
   - 选项页可以手动填服务器地址和令牌。
   - 令牌或地址在请求进行中变了，就丢弃那次响应。
3. **抓取**（逻辑以旧扩展为准）：
   - **YouTube**：从 `ytInitialPlayerResponse` 读字幕轨，优先人工字幕，其次匹配浏览器语言，再次中文。用 `fmt=json3` 拉取，转成 `SegmentInput`，最多 20000 段；实在不行就抓页面上的转录面板。发 `subtitles`。
   - **B 站**：在当前标签页的 MAIN world 里依次调用 `view`、`x/player/wbi/v2`（失败退回 `x/player/v2`）、字幕 JSON，15 秒截止。优先中文人工字幕，其次 `ai-*`。拿到就发 `subtitles`，拿不到就发 `link`。
   - **抖音**：MAIN world 在 document_start 挂钩 `/aweme/v1/web/aweme/detail/` 的响应，取 `bit_rate_audio[].audio_meta|play_addr.url_list` 里主机为 `*.douyinvod.com`、路径含 `audio` 的地址，发 `media`。
   - **小鹅通**：挂钩 `…video.detail_info.get/` 的响应，取 `video_audio_url`（`encrypt-k-vod.xet.tech/*.mp3`），发 `media`。
4. **弹窗**：对当前标签页先用 `lookupImport` 查是否已有；没有就给「交给 Verbatim」按钮，有就显示状态和打开详情页的链接。
5. **页内面板**：已导入的视频可以在原页面旁边打开面板，用 `getVideo`、`getTranscript`、`getNotes` 读取内容，转录进行中每 3 秒刷新。
6. 旧版的小鹅通 HLS 播放桥、抖音跳转桥、隐藏标签页自动启动，这一版都不做。

## 测试

- MCP，用假 `Library`：
  - 每个工具的 `structuredContent` 都通过契约 `output` 校验。
  - `get_transcript` 连续翻页能完整覆盖全文，并且一定会结束。
  - 没有令牌或令牌错误时返回 401。
  - 别人的视频 id 返回 not_found 那样的错误。
- 扩展：纯解析函数的测试，包括 json3 转分段、抖音和小鹅通音频地址筛选、B 站字幕轨选择。

## 验收

- `bun run check` 全绿。
- `bunx wxt build` 成功，在 Chrome 里以未打包方式加载，打开时没有报错。
- MCP 用 `bunx @modelcontextprotocol/inspector` 连本机（可以临时接一个假 `Library`），能列出 6 个工具并调用成功。

## 交还

### 完成情况

两部分都做完，`bun run check` 全绿。

- **MCP**（`apps/api/src/mcp/`）：`index.ts` 端点（鉴权、限流、按协议版本分流）、`server.ts` 注册 6 个工具、`tools.ts` 工具实现、`text.ts` 中文文本、`transcript-page.ts` 翻页、`errors.ts` 错误文字、`rate-limit.ts`。测试 `mcp.test.ts`，假实现 `fake-library.ts`（只给测试和本机 Inspector 用，生产代码不引用）。`mcpEndpoint(deps)` 和 `McpDeps` 签名没动。
- **扩展**（`apps/extension/`）：WXT，`src/entrypoints/` 下是 background、popup、options 和 4 个 content script（`verbatim` 配对桥、`platform` 抓取中转与页内面板、`douyin-hook` / `xiaoe-hook` 主世界挂钩）；纯解析函数在 `src/capture/`，服务器调用在 `src/lib/api.ts`。测试 `src/capture/capture.test.ts`、`src/lib/lib.test.ts`。

### B 线挂载 `/mcp` 时要注意

- `mcpEndpoint(deps)` 只在启动时调用一次，然后 `app.all("/mcp", (c) => endpoint(c.req.raw))`。限流计数存在它的闭包里，每个请求新建一次就等于没有限流。
- `/mcp` 不要经过 session、CORS、请求体解析或体积限制中间件：端点自己读原始请求体，只认 `Authorization: Bearer`，也不发 CORS 头。
- 工具只把 `DomainError` 的 `code` 转成固定中文，从不显示它的 `message`；其他异常一律显示「服务器内部出错」，并 `console.error` 记一条（含工具名和异常）。
- `transcribe_video` 遇到抖音、小鹅通、YouTube 链接时先调 `Library.lookup(userId, 原链接)`：有就当复用返回，没有就提示去用扩展，不调 `submit`。所以 `lookup` 要能接受非规范形式的链接（`youtu.be/…`、`m.douyin.com/…`），自己用 `recognize` 规范化。

### 决策

- **MCP 协议分流**：`isLegacyRequest` 判定 2025 年那一代的请求（`initialize` 握手的客户端）→ 自己接一个无状态的 `WebStandardStreamableHTTPServerTransport`，开 `enableJsonResponse`；2026-07-28 的请求 → `createMcpHandler(factory, { legacy: "reject" })`，默认 `auto` 模式下工具不发中途通知，所以实际总是单个 JSON 响应。两条路共用同一个 `buildMcpServer`。
- **身份传递**：新协议那条路通过 `authInfo.extra.userId` 传给工厂（`authInfo.token` 置空字符串，不把令牌传下去）；旧协议那条路直接用闭包。
- **限流**：每人每分钟 120 个 HTTP 请求（包括 `initialize` 和通知），固定窗口、内存计数，超了返回 429 加 `Retry-After`。无状态客户端每次调工具大约要 3 到 4 个请求，如果以后嫌紧，可以改成只数 `tools/call`。
- **转录没就绪**时，`get_video_notes` / `get_transcript` 返回工具错误（`isError`），文字说明状态和下一步；因为契约的 `output` 表达不了「还没好」。笔记正在重新生成时照常返回上一版，并注明。
- **时间戳链接**：只有 B 站和 YouTube 能跳到时刻，这两个平台出 `[mm:ss](链接)`；其他平台文本里是纯 `[mm:ss]`，结构化的 `link` 为 `null`（`timestampLink` 对它们会退回原页面地址，那不是时刻链接，按契约注释不当链接用）。
- **`get_transcript` 翻页**：段落按开始时间排序；定位到「开始时间不晚于 `from_seconds` 的最后一组段落」的第一段；只在开始时间严格增大的地方断页。这样 `next_from_seconds` 恰好是下一页第一段的开始，一定大于本页起点，而且不会把同一时刻开始的段落拆到两页（拆开会重复或死循环）。每次都拉全部分段再分组，保证各页段落边界一致。
- **扩展服务器地址**：`src/config.ts` 的 `DEFAULT_SERVER = "http://localhost:5320"` 是唯一常量，manifest 的 host 权限、配对桥的匹配都从它推出来；定下生产地址后只改这一处。自定义地址：`https://` 任意（保存时在点击里当场申请可选权限 `https://*/*` 的对应主机，授权后 background 用 `scripting.registerContentScripts` 在那个站点上注册配对桥）；`http://` 只允许 `localhost`，避免令牌明文走网络。
- **配对**：background 只接受「当前配置的服务器」或「内置默认地址」页面发来的 `verbatim.pair`，否则本机任意 localhost 页面都能塞一个自己服务器的令牌、接走导入。令牌只收 8 到 500 个可见 ASCII 字符。`verbatim.present` 的 `paired` 表示「存了令牌且服务器就是这个页面的源」。
- **令牌存放**：`storage.local`，并把访问级别设为 `TRUSTED_CONTEXTS`：content script 读不到令牌，所有服务器请求都在 background 发出。请求期间令牌或地址变了，响应作废（有测试）。账号切换时关闭各标签页上打开的面板。
- **抓取**：
  - YouTube 的播放器数据由 background 用 `executeScript({ world: "MAIN" })` 读取（先读 `movie_player.getPlayerResponse()`，再读 `ytInitialPlayerResponse`，都要求 `videoId` 与标签页一致，防止单页跳转后读到旧视频），不需要 `web_accessible_resources`；读不到就重新拉 watch 页面解析；字幕按「人工 > 浏览器语言 > 中文」依次试 `fmt=json3`；都不行才打开页面上的转录面板抓取。
  - B 站照旧：主世界里 `view` → `x/player/wbi/v2`（失败退回 `x/player/v2`）→ 字幕 JSON，每步前重新核对标签页地址，总共 15 秒；没字幕就发 `link`。`av` 号地址也支持。多 P 标题为「标题 · 分 P 名」，与 C 线一致。
  - 抖音、小鹅通：主世界挂钩在 `document_start` 挂上 `fetch` 和 XHR，只看那一个接口，按视频 id 缓存最近 20 个结果，只把 `{videoId, title, durationMs, mediaUrl}` 发给隔离世界；隔离世界按当前页面的视频 id 和音频主机规则再校验一遍（主世界的消息页面也能伪造）。抖音还支持信息流里的 `?modal_id=` 页面，规范成 `/video/<id>`。
- **长请求保活**：媒体导入时服务器在请求里下载音频，可能超过 30 秒；导入进行中 background 每 20 秒调一次 `runtime.getPlatformInfo()`，防止 service worker 被回收。
- **同一页面重复点**：进行中的导入按 `pageUrl` 合并，第二次点击等第一次的结果。
- **页内面板**：放在封闭的 shadow root 里，只用 `textContent` 和元素拼 DOM（笔记里的任何内容都不会当 HTML 执行）；时间戳点击会跳当前页面的 `<video>`；转录或笔记还在进行时每 3 秒刷新；页面切到别的视频就自动关掉。

### DeepTutor 1.6.12 兼容措施（能否连上以第 2 阶段联调为准）

- 旧协议请求完全按旧 VT 的方式服务：无状态、无会话 id、POST 直接回 `application/json`，不开 SSE；`GET` / `DELETE` 回 405（Python 客户端会忽略）。
- 不拒绝旧版本：SDK 支持 2024-10-07 到 2025-11-25，`initialize` 按客户端请求的版本协商；缺 `mcp-protocol-version` 头按 2025-03-26 处理。
- `Accept` 头只写了 `application/json` 或只写了 `text/event-stream` 的客户端也放行（SDK 要求两个都有，这里替它补上）。
- 不需要先 `initialize`：每个请求独立建服务器，直接 `tools/call` 也能用（测试就是这么调的）。
- 鉴权失败是 HTTP 401 + `WWW-Authenticate: Bearer`（令牌错时带 `error="invalid_token"`），与旧版一致。

### 偏离说明

- 声明了 `alarms` 权限（按说明），但目前没用到；保活用的是 `getPlatformInfo`。可以在确认不需要后删掉。
- 可选 host 权限只有 `https://*/*`（按说明），所以自定义服务器不能是非 localhost 的 http 地址（旧扩展允许 `http://*/*`）。
- 没做图标，Chrome 显示默认图标。

### 契约变更请求

1. `SearchHit` 加 `sourceUrl: z.url().nullable()`。现在 `search_videos` 要给命中处生成时刻链接，只能对每个 B 站 / YouTube 视频再调一次 `getVideo` 取原地址（N+1 查询）。
2. （低优先级）MCP `output` 里的可空字段（`source_url`、`link`、`JobError.detail`）被 zod 转成 JSON Schema 的 `type: ["string", "null"]`。Inspector `--strict` 报 11 条可移植性警告（0 错误）：只认单一 `type` 的客户端（如 Gemini 的函数声明子集）可能拒收。需要的话可以在契约里改用 `z.union([z.string(), z.null()])` 让它生成 `anyOf`。输入 schema 没有警告。

### 已验证

- `bun run check` 全绿（各工作区类型检查、Biome、边界检查、测试）。每条新断言都做过突变检查，改不红的一条（B 站字幕行的负数时间，已被通用过滤覆盖）已删掉。
- `bunx wxt build` 成功；生成的 manifest 权限只有 `storage`、`scripting`、`activeTab`、`alarms`，host 权限是各平台和 `http://localhost/*`，可选 `https://*/*`。
- MCP Inspector CLI（`bunx @modelcontextprotocol/inspector --cli http://localhost:5330/mcp --transport http --header "Authorization: Bearer …"`，用假 `Library` 在 5330 起的临时服务，用完已停）：它走旧协议握手（`initialize`，2025-11-25），`tools/list` 列出 6 个工具，6 个工具各调用一次都成功。另用 `@modelcontextprotocol/client` 2.2 分别以固定 2026-07-28、`auto`、旧协议三种方式连接，6 个工具都成功，结构化结果都通过客户端自己的 schema 校验，不存在的 id 返回工具错误（别人的 id 与不存在的 id 表现一致由单元测试覆盖）。
- 真实浏览器（本机 Google Chrome 154，无头、临时用户目录，经 CDP `Extensions.loadUnpacked` 加载 `.output/chrome-mv3`；假服务都在 5330，用完已停、端口已释放、临时目录已删）：
  - 扩展加载后 service worker 没有报错；选项页保存、测试连接正常；`http://localhost:5330` 上 `verbatim.ping` → `present(paired)`，`verbatim.pair` 成功并替换令牌，不像令牌的值被拒绝；弹窗能渲染。
  - 用 `--host-resolver-rules` 把 YouTube、B 站、抖音、小鹅通的主机指到本机 HTTPS 假页面：四个平台都抓取成功，发出的 `ImportRequest` 经假服务器用契约校验通过（YouTube 选中了人工中文字幕而不是英文自动字幕；B 站选中 `zh-CN` 人工字幕而不是 `ai-zh`；抖音、小鹅通发出 `media`，音频主机分别是 `douyinvod.com` 子域和 `encrypt-k-vod.xet.tech`）；第二次提交得到 `reused: true`；页内面板能打开，转录中每 3 秒刷新直到完成，原文和笔记两页都能显示（截图看过）。

### 未验证

- 真实的 YouTube / B 站 / 抖音 / 小鹅通页面和接口（登录态、真实响应格式、YouTube 字幕接口是否要求额外参数、转录面板兜底的真实 DOM）。
- 在 `chrome://extensions` 里用「加载已解压的扩展程序」按钮加载（上面用的是同一个加载器的 CDP 入口，不是界面）；点击工具栏图标打开弹窗后在平台页面上操作（弹窗走的消息都用脚本调用验证过）。
- 自定义 https 服务器：权限弹窗和动态注册的配对桥。
- 媒体导入超过 30 秒时的保活；content script 读不到 `storage.local`（已设置访问级别，没有专门探测）。
- 与 B 线真实服务端、与 DeepTutor 1.6.12 的联调（第 2 阶段）。

### 构建与加载扩展

```bash
cd apps/extension
bunx wxt build          # 产物在 apps/extension/.output/chrome-mv3
```

Chrome 打开 `chrome://extensions` → 右上角开「开发者模式」→「加载已解压的扩展程序」→ 选 `apps/extension/.output/chrome-mv3`。改代码后重新构建，再在扩展卡片上点刷新；磁盘上的文件变了不等于浏览器里生效。默认连 `http://localhost:5320`，在 Verbatim 设置页点「连接扩展」完成配对，或在扩展的选项页手动填服务器地址和扩展令牌。
