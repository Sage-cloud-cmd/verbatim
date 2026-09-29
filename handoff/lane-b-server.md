# B 服务端（apps/api、apps/worker、packages/core、packages/db）

先读根 `AGENTS.md`。拥有 `apps/api`（`src/mcp` 除外，那是 D 线的）、`apps/worker`、`packages/core`（`src/ports` 除外）、`packages/db`。

## 目标

实现契约里的全部 HTTP 路由、`Library` 与 `TokenAuth` 端口、任务队列和 worker。外部调用一律经过 `Platforms` 端口；测试用自己写的假 `Platforms`，不依赖 C 线。

## 步骤

1. **数据库**（`packages/db`）
   - `openDatabase(path)`：`bun:sqlite`，开 WAL、外键，`busy_timeout`。
   - Better Auth 配置：只开邮箱加密码，`disableSignUp: true`；启用 admin 插件（角色映射到契约的 `admin` / `member`）和 api-key 插件。用 CLI 生成 auth 表，替换 `src/auth-schema.ts`。
   - 令牌分 `mcp`、`extension` 两类，每类每人最多 5 个，`lastUsedAt` 最多 60 秒写一次。先确认 api-key 插件能按类区分和计数；做不到就自建一张令牌表，只存 SHA-256。在交还里写明选了哪种。
   - 用 drizzle-kit 生成迁移，另加一段手写 SQL：`segments` 上的 FTS5 表（`tokenize='trigram'`）和同步触发器。启动时自动迁移。
   完成标准：空库启动能建好全部表，重复启动不报错。
2. **业务规则**（`packages/core`，保持纯 TS，边界检查会拦住运行时依赖）
   - 状态推导：由任务、转录、笔记和是否配了 LLM，算出契约里的 `TranscriptState` / `NotesState`。排队位次和 worker 领取顺序用同一个排序。
   - 去重：同一人、同一 `sourceKey` 只有一个视频；重复提交返回它（`reused: true`），它的转录失败过就重新排队。
   - 字幕规整（扩展导入用）：按开始时间排序，去掉空行；缺 `end` 或不合法时用下一条的开始时间，最后一条用开始时间加 4 秒。
   - 导出渲染：
     - `srt`：编号，`HH:MM:SS,mmm --> HH:MM:SS,mmm`。
     - `vtt`：以 `WEBVTT` 开头，毫秒分隔符用 `.`。
     - `txt`：每段一行 `[HH:MM:SS] 文本`。
     - `md`：笔记（时间戳转成链接）后接 `## 完整转录`，每段一行 `- [HH:MM:SS](链接) 文本`。
3. **`Library` 实现**：每个方法都按 `userId` 限定，别人的 id 按 `not_found` 处理。
   - `importFromExtension` 的三种类型：
     - `link`：等同提交链接。
     - `media`：`recognize(pageUrl)` 必须是抖音或小鹅通，然后调用 `downloadEphemeral` 得到音频文件，建视频并排转录任务（`MediaInput` 用 `file`）。同一人、同一来源的导入串行处理。
     - `subtitles`：`recognize(pageUrl)` 必须是 YouTube 或 B 站，直接写入转录（`platform_subtitles`），配了 LLM 就排笔记任务。
   - 笔记：人工编辑用 `baseRevision` 做乐观锁，冲突返回 `conflict`。「重新生成」会覆盖笔记，并把 `edited` 置为 false。重新转录之后，如果笔记被人改过，就不自动覆盖，只标记 `stale`。
   - 搜索：查询至少 3 个字用 FTS5，更短的退回 `LIKE`；标题命中和原文命中都返回。原文命中带 `startMs`。
4. **服务商设置**：
   - Key 用 AES-256-GCM 加密。密钥文件由 `VERBATIM_SECRET_FILE` 指定，不存在就创建，权限 0600。
   - 请求里没带 Key 时，只有在服务商和 `baseUrl` 都没变的情况下才沿用已存的 Key。
   - 测试和获取模型列表都转给 `Platforms`，总时限 20 秒，每人每分钟最多 10 次。
5. **HTTP**（`apps/api`，Hono）
   - 写一个通用的 `mount(route, handler)`：
     - 按契约校验 params、query、body；失败返回 `validation_failed`，不回显输入。
     - 按 `access` 鉴权：session 走 Better Auth；extension 令牌走 `Authorization: Bearer`。
     - `DomainError` 按 `apiErrorStatus` 映射成状态码。
     - 开发和测试环境下用 schema 校验响应。
   - 挂上契约里的每一条路由，另加 `/api/auth/*`（Better Auth）和 `/mcp`（`mcpEndpoint`，来自 `./mcp`）。
   - 上传：`PUT` 流式写盘，校验大小和扩展名与 MIME 的对应（表见旧实现 `services/transcription.py:38-44`），24 小时未完成的上传清理掉。
   - 媒体播放支持 Range 请求。
   - 管理员不能停用或删除自己，也不能把最后一个管理员降级。
   - 命令行工具 `bun apps/api/src/cli.ts create-admin --email <邮箱>`，密码交互输入。
6. **Worker**（`apps/worker`）
   - 领取任务：`BEGIN IMMEDIATE` 加租约；心跳续租；租约过期的任务重新排队，最多 3 次，之后标记失败。并发数 `WORKER_CONCURRENCY`（1 到 4，默认 2）。
   - 每个任务有 90 分钟墙钟上限，超时通过 `AbortSignal` 结束，错误码 `timed_out`。
   - 转录任务：`fetchMedia` → 有平台字幕就直接用；没有就先试 `asr_primary`，失败再试 `asr_backup`，两栏都没配就是 `asr_not_configured` → 保存转录（`revision` 加 1）→ 配了 LLM 就排笔记任务。音频保留到期再删。
   - 笔记任务：调用 `writeNotes`，保存时记下所依据的 `transcriptRevision`。
   - 每小时清理一次：删除过期音频和过期上传，文字永不删除。定时写 `worker_heartbeats`。

## 测试（只测会静默出错的地方）

- 权限隔离：用另一个人的视频 id 调 `Library` 的每个方法，都是 `not_found`。
- 路由覆盖：遍历契约的 `routes`，每一条都已挂载。
- 队列状态机：领取、租约过期重排、第 3 次失败标记失败、同一任务不会被两个 worker 同时领取。
- 去重与失败后重排；笔记乐观锁冲突；状态推导覆盖每个状态；重新生成与编辑后的 `stale` 规则。
- Key 永不出现在任何响应和错误里。

## 验收

- `bun run check` 全绿。
- 用假 `Platforms` 在本机起 api 和 worker，完整走一遍：建管理员 → 登录 → 提交 → 转录 → 笔记 → 搜索 → 导出。

## 交还

（在这里写进度、遇到的问题、契约变更请求）
