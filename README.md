# Verbatim

把视频变成带时间点的文字和一份 AI 笔记，存进你自己的视频库，能搜、能读，也能交给 AI 助手来问。

它是给几个朋友一起用的小型自建服务：管理员给每个人开账号，每人有自己的视频库，用自己填的语音识别和大模型 Key，费用各付各的，互相看不到对方的东西。

## 它能做什么

- **转文字**：交给云端语音识别（阿里云百炼、硅基流动等），每句都带时间点；主服务失败自动换备用的。
- **写笔记**：用你配置的大模型，按话题分节写一份笔记，每节标出对应的视频时间段。没配大模型就只出文字，之后可以补生成。
- **视频库**：在网页里看文字和笔记、全文搜索；一整套课（B 站多 P、小鹅通课程）归成一个合集。
- **给 AI 助手用**：通过 [MCP](https://modelcontextprotocol.io)（AI 助手调用外部工具的统一协议）开放 12 个工具，比如提交转录、搜索视频、读笔记、读原文。目前接的是 [DeepTutor](https://github.com/HKUDS/DeepTutor)，别的支持 MCP 的客户端也能接。

## 视频从哪儿来

| 来源 | 怎么进来 |
| --- | --- |
| B 站、抖音 | 贴链接，服务器自己去取；B 站多 P 可以整套提交 |
| 公开的音视频链接 | 贴链接，服务器直接下载 |
| 小鹅通（课程、直播回放） | 浏览器扩展在你自己登录的状态下，把音频地址递给服务器；整门课可以一次提交 |
| YouTube | 浏览器扩展直接把字幕递过来 |
| 本地文件 | 网页里上传，手机也能传 |

服务器只用平台允许匿名访问的方式取内容：不冒充任何人、不用别人的 Cookie、不过验证码，平台拒绝就停。

## 在自己电脑上跑起来

需要 [Bun](https://bun.sh) 1.4 或更新，以及 `ffmpeg`（macOS 上 `brew install ffmpeg`）。

```bash
bun install

# 1. 接口，默认 http://127.0.0.1:5320，数据存在 ./data
bun apps/api/src/index.ts

# 2. 另开一个终端：后台干活的程序（下载、识别、写笔记）
bun apps/worker/src/index.ts

# 3. 再开一个终端：建管理员账号（会让你输入密码）
bun apps/api/src/cli.ts create-admin --email you@example.com

# 4. 网页，打开 http://localhost:5310
cd apps/web && VERBATIM_API=http://127.0.0.1:5320 bun run dev
```

登录后在「设置」里填语音识别和大模型的 Key，就可以贴链接转录了。

只想改网页、不想跑真接口：`cd apps/web && bun run mock`，再另开终端 `bun run dev`，网页会连一个自带假数据的接口。

浏览器扩展：`cd apps/extension && bun run build`，然后在 Chrome 的「扩展程序」页面打开开发者模式，加载 `apps/extension/.output/chrome-mv3`。

## 部署到服务器

`deploy/` 里是作者自己线上用的整套脚本：systemd 服务、nginx 配置、发布脚本 `ship.sh`、服务器安装脚本 `remote.sh`、每天的加密异地备份（恢复办法见 [`deploy/RESTORE.md`](deploy/RESTORE.md)）。

这些脚本按作者的服务器写死了域名和地址。自己部署时，至少要改 `deploy/remote.sh` 里的 `SITE`、nginx 配置里的域名，并用 `VERBATIM_SSH=用户@你的服务器 bash deploy/ship.sh` 发布。可调的环境变量见 [`deploy/verbatim.env.example`](deploy/verbatim.env.example)。

## 仓库里都是什么

| 位置 | 是什么 |
| --- | --- |
| `apps/web` | 网页：视频库、阅读、搜索、设置、管理页（React） |
| `apps/extension` | 浏览器扩展：在视频页上一键提交、导入整门课（WXT） |
| `apps/api` | 接口：登录、各种请求、给 AI 助手的 MCP 入口（Hono） |
| `apps/worker` | 后台干活的程序：排队领任务，下载、识别、写笔记 |
| `packages/contract` | 所有程序之间怎么说话，只在这里定义一次（zod） |
| `packages/core` | 业务规则，不碰数据库和网络 |
| `packages/db` | 数据库表结构和存取（SQLite + Drizzle） |
| `packages/platforms` | 所有对外的调用：各视频平台、语音识别、大模型 |
| `deploy` | 上线、备份、恢复用的脚本和配置 |
| `scripts` | 检查各部分之间的依赖有没有越界 |
| `AGENTS.md` | 开发约定，写给参与开发的人和 AI 代理看；各子目录还有自己的一份 |

依赖只能从上往下：`apps` 用 `packages`，`packages` 之间也有固定方向，`bun run boundaries` 会检查。

## 开发

```bash
bun run check   # 类型检查、代码规范、依赖边界、全部测试
```

全部通过才算改完。更细的约定（测试写什么、数据和安全底线）见 [`AGENTS.md`](AGENTS.md)。

## 来历

Verbatim 是 2026 年 9 月从零重写的版本，前身是用 Python 写的 VideoTranscriber。旧代码保存在本仓库的 [`legacy-vt`](https://github.com/Sage-cloud-cmd/verbatim/tree/legacy-vt) 分支，只作参考，不再更新。

## 许可

暂未选择开源许可证。在那之前，代码可以看，但不能拿去使用或分发。
