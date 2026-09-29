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

（在这里写进度、遇到的问题、契约变更请求）
