# 当前阶段：第 1 阶段，四条线并行开发

地基已经就位，`bun run check` 全绿：契约（`packages/contract`）、端口（`packages/core/src/ports`）、表结构（`packages/db/src/schema.ts`）、时间线纯函数（`packages/core/src/domain/timeline.ts`）、`/mcp` 挂载点（`apps/api/src/mcp/index.ts`）、边界检查。各线依赖已预装。

## 开发线

| 线 | 拥有的文件夹 | 说明 | 状态 |
|---|---|---|---|
| A 页面 | `apps/web` | [handoff/lane-a-web.md](handoff/lane-a-web.md) | 未开始 |
| B 服务端 | `apps/api`（除 `src/mcp`）、`apps/worker`、`packages/core`（除 `src/ports`）、`packages/db` | [handoff/lane-b-server.md](handoff/lane-b-server.md) | 未开始 |
| C 平台适配 | `packages/platforms` | [handoff/lane-c-platforms.md](handoff/lane-c-platforms.md) | 未开始 |
| D 扩展与 MCP | `apps/extension`、`apps/api/src/mcp` | [handoff/lane-d-extension-mcp.md](handoff/lane-d-extension-mcp.md) | 未开始 |

`packages/contract`、`packages/core/src/ports`、`scripts/`、根目录配置归 Claude。四条线互不依赖对方的实现：A、D 对着契约开发，B、C 在端口处碰头，各自用假实现测试。

## 怎么并行

- 每条线在自己的 git worktree 和分支上工作（`lane/a-web`、`lane/b-server`、`lane/c-platforms`、`lane/d-extension-mcp`），从 `main` 拉出。
- 进度、交还说明、契约变更请求都写在**本线自己的说明文件**末尾，不改本文件，避免冲突。本表的状态由 Claude 更新。
- 完成后交 Claude 验收，合并回 `main`。

## 仍然有效的决策

- 多用户：管理员建号，不开放注册，无邀请码。每人各自的视频库、令牌、服务商 Key，互相不可见。
- 语音识别只用云端：`asr_primary` 失败再试 `asr_backup`；没有本地模型。没配 LLM 就不生成笔记。
- 平台：B 站和公开媒体链接由服务器抓；抖音、小鹅通由扩展递音频地址；YouTube 由扩展递字幕；本地上传。
- 文字永久保留；音频保留 7 天（供播放和重试），到期只删音频。
- 默认上限：单个视频 3 小时、上传 4 GiB、每人同时 3 个转录任务、worker 并发 2、单个任务墙钟 90 分钟。都可用环境变量调整。
- 同一来源再次提交返回已有视频（`reused: true`）；如果它的转录失败了，顺带重新排队。
- 旧 VT 不迁移数据，线上旧版照常运行到切换那天。

## 第 2 阶段（四条线都合并后，Claude 负责）

端到端联调；部署到服务器（Bun + systemd + nginx）；DeepTutor 开多用户、每人配自己的 MCP 令牌；切换域名；旧版下线存档。
