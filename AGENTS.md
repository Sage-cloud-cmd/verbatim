# Verbatim

Verbatim 把视频变成带时间戳的文字，是 DeepTutor 的视频入口。几个朋友各有账号、各自的视频库、各自填自己的语音识别与 LLM Key。学习本身（答疑、出题、讲解、记忆）交给 DeepTutor，Verbatim 只提供原料和工具：摄入、转录、一份 AI 笔记、搜索、MCP。

## 分工

- Claude：拆任务、维护契约（`packages/contract`）和端口（`packages/core/src/ports`）、验收、合并。
- Codex 等实现代理：按 `HANDOFF.md` 领一条开发线，只改这条线拥有的文件夹。
- `HANDOFF.md` 只描述当前阶段；任务结束就清空重写，不积累历史。

## 结构与依赖方向

```
packages/contract   唯一的接口定义（zod）：HTTP 路由表、MCP 工具、扩展消息
packages/core       业务规则与端口接口；纯 TS，浏览器和服务端都能跑
packages/db         Drizzle + SQLite：表结构、迁移、数据访问
packages/platforms  B 站、抖音、小鹅通、公开链接、百炼、硅基流动、LLM
apps/api            Hono：HTTP 路由、Better Auth、/mcp
apps/worker         任务队列消费者
apps/web            React 页面，依赖 contract 和 core 的纯函数
apps/extension      浏览器扩展（WXT），依赖 contract 和 core 的纯函数
deploy/             上线：systemd、nginx、服务器安装脚本 remote.sh、发布脚本 ship.sh
```

允许的依赖写在 `scripts/check-boundaries.ts`，它是唯一依据。跨线协作只经过契约和端口：需要改它们时，写进 `HANDOFF.md` 的「契约变更请求」，由 Claude 改。

## 完成的定义

- `bun run check` 全绿：各工作区类型检查、Biome、边界检查、测试。
- 各开发线说明里列出的额外验收（真实浏览器、MCP Inspector、扩展加载）逐项做完，已验证和未验证分开写。

## 测试

只为「改错了会静默出问题」的东西写测试：契约、边界、状态机、权限隔离、数据与安全约束、修好的缺陷。断言行为，不断言源码字面量。每条新断言做一次突变检查：把实现改坏，测试必须变红，不红就删掉。

## 数据与安全底线

- 服务商 Key 加密存储，只在调用那一刻解密；不写日志、不回传、不出现在错误信息里。
- 临时签名媒体地址（扩展递来的，或服务器自己从平台取到的）只在下载那一次调用里存在，不进数据库、日志、错误信息或任务详情。
- 服务器取平台内容只用平台对匿名访问放行的请求：不伪造签名、不用任何人的账号或 cookie、不过验证码；平台拒绝就停，不硬闯（抖音的做法和边界见 `packages/platforms/AGENTS.md`）。
- 每个查询都按 `userId` 限定；别人的视频 id 和不存在的 id 行为完全一致（`not_found`）。唯一例外是 `packages/db/src/shared.ts`：公开平台（B 站、抖音、YouTube、公开网址）的视频第一次转录时，复制别人已转好的同一视频（完整、说话人已定），只带视频本身的内容，不带对方改过的标题和笔记、主力识别为什么退到备用、说话人为什么缺；上传、小鹅通、学丞永不共享。
- 测试只用临时目录和内存数据库，不碰 `data/`；不读取、不打印 `.env`。
- 扩展只申请 `storage`、`scripting`、`activeTab`、`alarms` 和各平台、Verbatim 自身的 host 权限；小鹅通店铺的自定义域名由用户在弹窗里点「在这个网站上启用」后按网站申请。

## 技术栈与命令

依赖版本看各 `package.json`，命令看根 `package.json` 的 `scripts`。运行时是 Bun（自带 SQLite、测试、TS 执行），各包直接导出 `src/*.ts`，不需要构建步骤。多条线并行合并时 `bun.lock` 冲突：任取一边，再跑一次 `bun install`。

## 交流

叙述用简体中文，代码、命令和标识符用英文。先给结论和影响，再给证据；明确区分已验证、推断和未验证。
