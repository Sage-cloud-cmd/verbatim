# Verbatim

**把任何视频，变成可检索、可引用、可被 AI 调用的知识。**

贴一个链接，Verbatim 会抽出音频、并发送往云端识别，几分钟内交回逐句带时间点的全文和一份按话题分节的 AI 笔记，存进你自己的视频库。你可以全文搜索、按合集连读，也可以让 AI 助手通过 MCP 直接读取、提问。

```mermaid
flowchart LR
    S["B 站 · 抖音 · 小鹅通<br/>YouTube · 本地文件"] --> API["API<br/>鉴权 · 入队"]
    API --> Q[("任务队列")]
    Q -->|租约领取| W["Worker"]
    W -->|2 分钟分片并发| ASR["语音识别<br/>百炼 · 火山引擎 · ElevenLabs"]
    W --> LLM["大模型<br/>分节笔记"]
    W --> DB[("视频库<br/>SQLite · FTS5")]
    DB --> WEB["网页<br/>阅读 · 搜索 · 合集"]
    DB --> MCP["MCP · 12 个工具"] --> AI["DeepTutor 等 AI 助手"]
```

## 亮点

- **快**：长音频切成 2 分钟一片并发识别，长视频不用排成一条长队；主识别服务失败自动切换备用服务。
- **准**：逐句时间戳，可区分说话人；笔记每一节都标出对应的视频时间段，点一下就能回到原处。
- **全**：B 站（含多 P 整套）、抖音、小鹅通课程与直播回放、YouTube 字幕、公开链接、本地上传，一套课在库里自动归为一个合集。
- **AI 原生**：内置 MCP 服务，12 个工具覆盖提交转录、检索、读全文、读笔记、取合集。AI 助手可以自己把一段视频变成学习材料。
- **多用户、零信任**：每人独立的视频库、令牌和服务商 Key；Key 以 AES-256-GCM 加密存储，只在调用那一刻解密；越权访问与访问不存在的资源返回完全相同的结果。
- **可靠**：任务队列基于租约，Worker 中途崩溃会被别的 Worker 接手，结果不会写重；支持每天自动做 age 加密的异地备份。

## 架构

全栈 TypeScript，运行在 Bun 上的 monorepo（单仓多包），契约先行：

| 层 | 模块 | 职责 |
| --- | --- | --- |
| 应用 | `apps/web` | 网页端，React + TanStack Router / Query |
| | `apps/extension` | 浏览器扩展，WXT，在视频页一键提交、整门课导入 |
| | `apps/api` | HTTP 接口与 MCP 服务，Hono + Better Auth |
| | `apps/worker` | 任务消费者：下载、识别、生成笔记 |
| 核心 | `packages/contract` | 唯一的接口定义（zod），HTTP 路由、MCP 工具、扩展消息都在这里定义，两端运行时校验 |
| | `packages/core` | 纯业务规则与端口接口，不依赖任何 I/O |
| | `packages/db` | Drizzle + SQLite，FTS5 全文索引 |
| | `packages/platforms` | 所有外部系统的适配器：视频平台、语音识别、大模型 |

依赖方向由 `scripts/check-boundaries.ts` 强制检查：应用只能依赖核心包，核心包之间单向依赖，越界即检查不通过。配合近 2000 个测试，多个开发者（包括 AI 代理）可以并行开发而互不踩踏。

## 快速开始

需要 [Bun](https://bun.sh) 1.4+ 和 `ffmpeg`。

```bash
bun install

bun apps/api/src/index.ts                                    # API，默认 :5320
bun apps/worker/src/index.ts                                 # Worker
bun apps/api/src/cli.ts create-admin --email you@example.com # 创建管理员

cd apps/web && VERBATIM_API=http://127.0.0.1:5320 bun run dev  # 网页，打开 :5310
```

登录后在「设置」中填入语音识别与大模型的 Key，即可开始转录。

浏览器扩展：`cd apps/extension && bun run build`，在 Chrome 开发者模式下加载 `.output/chrome-mv3`。

生产部署（systemd、nginx、一键发布、异地备份与恢复）见 [`deploy/`](deploy/)，可调参数见 [`verbatim.env.example`](deploy/verbatim.env.example)。

## 开发

```bash
bun run check   # 类型检查 · Biome · 依赖边界 · 全部测试
```

开发约定见 [`AGENTS.md`](AGENTS.md)。
