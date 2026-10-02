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

### 结论

全部步骤做完，`bun run check` 全绿（46 个测试）。用假 `Platforms` 在本机 5320 端口起 api 和 worker，完整走通了验收流程。有 2 条契约变更请求（见下），其中第 1 条影响 A 线的「粘贴分享文本」。

### 做了什么

- `packages/core/src/domain`：状态推导 `status.ts`、字幕规整 `subtitles.ts`、导出渲染 `exports.ts`、搜索辅助 `search.ts`、Key 沿用规则 `providers.ts`、管理员守卫 `admin.ts`、上传扩展名与 MIME 表 `media.ts`。都是纯函数。
- `packages/db`：
  - `openDatabase`：开 WAL、外键、`busy_timeout`，启动时自动迁移。api 和 worker 同时启动时迁移会撞车，输的一方重试即可。
  - 迁移：`drizzle/0000_init.sql` 由 drizzle-kit 生成；`0001_segments_fts.sql` 手写，含 FTS5 trigram 表和同步触发器。
  - `auth-schema.ts` 由 Better Auth CLI 生成。
  - 队列 `queue.ts`，负责领取、续租、过期重排、关停时交还、排队位次。
  - 各表的数据访问、Key 加密 `secrets.ts`、共享环境变量 `env.ts`、数据目录布局 `paths.ts`。
  - 假 `Platforms`：`src/testing.ts`，对外导出为 `@verbatim/db/testing`。
- `apps/api`：
  - 鉴权：`auth.ts` / `auth-plugins.ts`（Better Auth）。
  - HTTP：通用挂载 `http/mount.ts`、契约全部路由 `http/routes.ts`；`app.ts` 负责鉴权、`/api/auth/*` 白名单和挂载 `/mcp`。
  - `Library` 实现和导出在 `library/`。
  - 其余模块：令牌 `tokens.ts`、服务商设置 `providers.ts`、上传 `uploads.ts`、带 Range 的媒体 `media.ts`、用户管理 `admin.ts`、命令行 `cli.ts`、装配 `server.ts`、配置 `config.ts`。
- `apps/worker`：
  - `runner.ts`：并发、续租、墙钟超时，关停时把任务交还队列。
  - 任务：`jobs/transcribe.ts`、`jobs/notes.ts`。
  - 每小时清理 `cleanup.ts`；配置 `config.ts`。

### 规格留给我选的地方，以及其他决定

1. **令牌自建表，没用 api-key 插件**（依赖也从 apps/api 删了）。
   - 插件其实能用 `configId` 区分两类令牌、按 `referenceId` 计数，但有两个问题：每次校验都会写 `lastRequest`，做不到 60 秒才写一次；它还会在 `/api/auth/api-key/*` 暴露创建接口，可以绕过每类 5 个的上限。
   - 自建的 `access_tokens` 表只存 SHA-256。令牌格式 `vb_mcp_…` / `vb_ext_…`，`start` 取前 12 个字符。
2. **Better Auth 只放行白名单路径**：
   - 放行：`sign-in/email`、`sign-out`、`get-session`、`change-password`、`update-user`、`list-sessions`、`revoke-session(s)`、`revoke-other-sessions`、`ok`、`error`。
   - 其余一律 404，包括 sign-up 和 admin 插件的 impersonate 等接口。用户管理只走 `/api/admin/*`，守卫没法绕开。
   - 「停用」就是 admin 插件的 `banned`。停用时会删掉这个人的全部会话，令牌立即失效，排队中的任务暂停（不被领取，也不占位次）。
   - 关掉了 telemetry。CLI 用的是 `bunx auth@1.7.6 generate`，因为 `@better-auth/cli` 停在 1.4.21。
3. **Better Auth 的 secret 不用另配**：从 `VERBATIM_SECRET_FILE` 用 HKDF 派生，和加密服务商 Key 的密钥各自独立。
4. **表结构改动**：
   - `segments` 加了整数主键 `id`，`(video_id, idx)` 改成唯一索引。FTS5 外部内容表需要稳定的 rowid，而隐式 rowid 在 VACUUM 后可能变。
   - 新增 `access_tokens` 表。
5. **队列**：
   - 转录和笔记共用一个队列，按 `created_at, id` 领取，排队位次用同一条查询算。
   - 同一视频新任务的 `created_at` 严格晚于上一个，否则同一毫秒内重试会偶发显示成「仍失败」。这个 bug 是在测试里发现并修好的。
   - 租约 90 秒，每 20 秒续一次。租约第 3 次过期就判失败，错误码 `internal`。
   - worker 收到 SIGTERM 时，把正在跑的任务交还队列，不计入重试次数。
6. **每人同时 3 个转录任务**：提交、导入、重试时检查，超出返回 `limit_reached`。检查和入队在同一个 IMMEDIATE 事务里。
7. **笔记**：
   - 只在「还没有笔记」或「笔记没被人改过」时自动排笔记任务。
   - AI 结果写入时，如果任务排队之后有人改过笔记，就保留人的版本、丢弃 AI 结果。
   - 显式「重新生成」会覆盖在它之前做的编辑，并把 `edited` 置为 false。
   - 视频还没有笔记时，`getNotes` 返回 `not_found`。
8. **失败后重排**只在还能拿到音频时进行：B 站和公开链接可以；上传、抖音、小鹅通要求 `sources/` 里的原始文件还在。
   - 原始文件不在时，`retry` 返回 `conflict`，提示去扩展里重新导入。
   - 扩展再递来一次 `media`，会重新下载并重排。
9. **`media` 导入**：
   - 声明的 `durationMs` 超过上限就直接返回 `payload_too_large`，不下载。
   - 下载出错只回固定文案，不透传适配器的原始消息（里面可能带签名地址）。
   - 有测试确认签名地址不会进数据库文件。
10. **`subtitles` 导入**：
    - 已有且没失败，原样返回。
    - 已有但失败了，直接写入字幕转录。
    - 没给 `durationMs` 就用最后一段的结束时间。
11. **导出**：
    - srt / vtt 逐段输出。
    - txt / md 按 `groupParagraphs` 的阅读段落输出（和旧版一致），时间戳格式 `HH:MM:SS`。
    - md 开头加 `# 标题`；笔记里裸的 `[mm:ss]` 转成链接，已经是链接的不动；上传的视频不加链接。
12. **分页**：
    - 转录分页的 `cursor` 是下一段的 `index`；`fromMs` / `toMs` 取和区间重叠的段。
    - 视频列表的 `cursor` 是 base64url(`createdAt:id`)。
13. **没识别出任何文字**按 `asr_failed` 处理。
14. **服务商测试和模型列表的出错处理**：
    - 测试时适配器抛错，按错误码映射成 `auth_failed`、`quota_exceeded` 或 `timeout`，其余归为 `unreachable`。
    - 获取模型失败只回固定中文文案：Key 被拒是 `validation_failed`，额度不足是 `limit_reached`，其余是 `internal`。
    - worker 保存错误详情前，把当次用到的 Key 替换成 `***`。
15. **带会话的写请求**：`Origin` 不在可信来源里就返回 403。这是 SameSite=Lax 之外的第二道防护；没带 `Origin` 的请求（curl 之类）照常放行。
16. **`VERBATIM_FAKE_PLATFORMS=1`** 会让 api 和 worker 都换上离线的假 `Platforms`，启动时打印警告。A 线可以拿它当真服务器来联调。

### 环境变量与运行

| 变量 | 默认 | 说明 |
|---|---|---|
| `VERBATIM_DATA_DIR` | `./data` | 数据库、密钥、上传、原始文件、音频都在这里 |
| `VERBATIM_DB_PATH` | `<data>/verbatim.db` | |
| `VERBATIM_SECRET_FILE` | `<data>/secret.key` | 不存在就创建，权限 0600。丢了它，已存的 Key 解不开，所有人也会被登出 |
| `VERBATIM_PORT` | `5320` | API 端口 |
| `VERBATIM_PUBLIC_ORIGIN` | `http://localhost:<port>` | Better Auth 的 baseURL，也是 MCP 链接的前缀 |
| `VERBATIM_TRUSTED_ORIGINS` | 空 | 逗号分隔，开发时填 Vite 地址，例如 `http://localhost:5173` |
| `VERBATIM_MAX_UPLOAD_MB` | `4096` | |
| `VERBATIM_MAX_DURATION_MINUTES` | `180` | |
| `VERBATIM_MAX_ACTIVE_JOBS` | `3` | 每人同时的转录任务数 |
| `WORKER_CONCURRENCY` | `2` | 1 到 4 |
| `VERBATIM_JOB_TIMEOUT_MINUTES` | `90` | |
| `NODE_ENV=production` | | 生产环境设置，关闭响应的契约校验 |

音频保留期不是环境变量：管理员在管理页选（30 / 90 / 180 天或永久，没选过是 30 天），存在数据库的 `site_settings` 表；API 每个请求、worker 每次清理和每个任务都现读。旧的 `VERBATIM_MEDIA_RETENTION_DAYS` 已不再读取。

```bash
bun apps/api/src/cli.ts create-admin --email you@example.com [--name 名字]  # 交互输入两次密码；管道输入时只读一行。邮箱已存在时改为提升成管理员、启用并重设密码
bun apps/api/src/index.ts       # API
bun apps/worker/src/index.ts    # worker（和 API 用同一套 VERBATIM_* 环境变量）
```

改了 auth 插件，要重新生成表结构时，命令写在 `apps/api/scripts/auth.config.ts` 的注释里；之后在 `packages/db` 里跑 `bunx drizzle-kit generate`。

### 给集成的人

- `apps/api/src/platforms.ts` 和 `apps/worker/src/platforms.ts` 里的 `loadPlatforms()` 现在是桩：每个方法都抛 `JobFailure("internal", "platforms not wired yet")`。合并 C 线后改成 `createPlatforms(...)`，保留 `VERBATIM_FAKE_PLATFORMS` 那个分支。
- `/mcp` 已用 `app.all("/mcp", …)` 挂上，传入 `{ library, tokens: tokens.auth, publicOrigin }`。
- 服务端没开 CORS，扩展应该从 background 发请求。如果 D 线要在 content script 里直接调接口，得给 Bearer 路由加 `Access-Control-Allow-Origin: *`。
- 部署时 api 和 worker 要读同一个数据目录和同一个密钥文件。

### 契约变更请求

1. **`CreateVideoRequest` 的 `url`**：从 `z.url()` 改成 `z.string().trim().min(1).max(2000)`。
   - 原因：A 线要求输入框能直接粘贴分享文本，`Platforms.recognize` 也接受分享文本，但现在契约在请求进服务端之前就把「看看 https://…」拒掉了（已实测）。
   - 服务端逻辑已经按分享文本处理，契约一改就生效。改之前，A 线得先在前端取出第一个链接再提交。
2. **`NotesState` 加一个「还没生成、可以生成」的状态**，建议叫 `{ state: "none" }`。
   - 原因：转录完成时还没配 LLM、之后才配上的视频，目前只能报 `failed` 加 `llm_not_configured`，detail 写着「转录完成时还没有配置 LLM，可以点「重新生成」」。

### 已验证

- `bun run check` 全绿：各工作区类型检查、Biome、边界检查、46 个测试，连续多次运行都稳定。
- 每条新断言都做过突变检查，60 多个突变全部让测试变红。
  - 中途有几条一开始没变红，都补好了：签名地址泄漏的兜底分支、转录时间窗的期望、清理测试里「文字没删」和「上传行已删」两条断言。
  - 「停用后被登出」有两道保护，两道同时去掉时测试变红。
- 本机 5320 端口：
  - 空库上同时启动 api 和 worker，没有报错；密钥文件权限是 0600。
  - 用假 Platforms 完整走了一遍：建管理员（CLI，密码从管道输入）→ 登录 → 配置 ASR 和 LLM → 测试、获取模型列表 → 提交 B 站链接 → 转录 → 笔记 → 转录分页 → 搜索（FTS 和 LIKE 两条路径）→ 导出 md 和 srt → 媒体 Range 请求返回 206 → 用扩展令牌导入字幕并 lookup → health 显示 worker 在线。
  - 20 MB 本地上传：流式写盘 → 转录 → 原始文件被清掉、音频保留。
  - 日志和数据库文件里查不到 Key 和密码。
  - 每次结束后端口已释放，临时目录已删除。

### 未验证

- 和真实 Platforms（C 线）联调，以及真实的 B 站、ASR、LLM。
- `/mcp`（D 线）；浏览器里经 Vite 代理的真实登录和 cookie。
- CLI 在真实终端里的隐藏输入：只测了管道输入。
- worker 收到 SIGTERM 时交还运行中的任务：有代码，没有测试，也没在真实进程里观察到（假任务瞬间就完成了）。
- api 和 worker 同时迁移时的重试：同时启动没报错，但不确定这次是否真的撞上了竞争。
- 90 分钟墙钟：只用 50 ms 的上限测了超时路径。
