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

（在这里写进度、遇到的问题、契约变更请求）
