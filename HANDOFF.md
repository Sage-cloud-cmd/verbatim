# 当前阶段：第 2 阶段，真实环境验证与上线

第 1 阶段（四条线并行开发）已在 2026-09-29 全部合入 `main`，`bun run check` 全绿。

## 已经验证的

- **服务端 + 真实平台适配**（本机）：
  - 粘贴分享文字提交 B 站链接后，服务器真实下载并处理音频，标题和时长立即写入。
  - `b23.tv` 短链复用已有视频。
  - 扩展令牌导入字幕；中文全文搜索带时刻链接；导出 Markdown。
- **MCP**：旧式无状态 JSON 连接；6 个工具的列出和调用；不带令牌返回 401。
- **页面 + 真实服务端**（本机，假平台适配）：
  - 登录 → 配置服务商 → 提交 → 自动走完转录和笔记 → 详情页（真 B 站播放器、转录、笔记）→ 搜索 → 管理页。
  - 手机宽度没有横向滚动。
- **敏感数据**：日志和数据库里查不到 Key、令牌或密码。

## 下一步（按顺序）

1. **真实 Key 冒烟**（需要用户）：用自己的百炼 / 硅基流动 Key 跑 `packages/platforms/scripts/smoke.ts`，确认识别和笔记的真实返回。命令见 `handoff/lane-c-platforms.md` 的交还。
2. **部署**：2026-09-29 已上线到 `ubuntu@138.2.111.114`，和旧 VT、DeepTutor 并存，互不影响。
   - 代码在 `/opt/verbatim/current`，指向 `releases/<sha>`；数据在 `/var/lib/verbatim`；配置在 `/etc/verbatim/verbatim.env`。
   - 服务：`verbatim-api`（只监听 127.0.0.1:5320）、`verbatim-worker`、`verbatim-backup.timer`（每天 04:00 UTC，保留 14 份）。
   - nginx 站点：`verbatim.0798520.xyz`。
   - 管理员账号已建好，初始密码在服务器 `/etc/verbatim/admin-initial.txt`（仅 root 可读）。
   - 以后发布：在 Mac 上跑 `bash deploy/ship.sh`。
   - HTTPS 已开（Let's Encrypt，certbot 自动续期；HTTP 自动跳 HTTPS）。DNS 在 atrustdns，新记录刚加时 Let's Encrypt 可能报 SERVFAIL，先用 `certbot --dry-run` 试到通过再签正式证书。
   - 用户待办：用 `sudo cat /etc/verbatim/admin-initial.txt` 取初始密码登录，改密码后删掉该文件。
   - 待办：异地备份（数据库和 `secret.key` 都要）。
3. **扩展真机**：在用户的 Chrome 里加载 `apps/extension/.output/chrome-mv3`，对 B 站、抖音、小鹅通、YouTube 真页面各走一次。
4. **DeepTutor**：开 `AUTH_ENABLED`，给朋友建号；每人在「学习空间 → MCP 服务」里配自己的 Verbatim MCP 令牌；实测对话调用。
5. **切换**：旧 VT 下线、数据存档；朋友改用新地址。
6. **视觉**：已按 Claude Design 定稿（设计包在用户电脑 `~/Downloads/Verbatim前端页面设计/design_handoff_verbatim`）重做 `apps/web` 全部页面，功能和接口不变，尚未提交。
   - 待用户在浏览器验收；验收后提交，再 `bash deploy/ship.sh` 发布。
   - 未验证：Safari 与真机手机、拖文件进提交区、列表里的「生成笔记」按钮（模拟后端没有这个状态）。

`handoff/lane-*.md` 的交还部分记录了各线的决定、配置和未验证项，是第 2 阶段的参考。第 2 阶段结束时，把仍然有用的运行说明并进对应的 `AGENTS.md`，然后删除这些文件。

## 仍然有效的决策

- **账号**：多用户，管理员建号，不开放注册。每人各自的视频库、令牌、服务商 Key，互相看不到。
- **语音识别**：只用云端，主服务失败再用备用服务。没配 LLM 就不生成笔记，之后配上可以手动生成。
- **来源**：
  - B 站和公开媒体链接由服务器抓取。
  - 抖音、小鹅通由扩展递来音频地址。
  - YouTube 由扩展递来字幕。
  - 也可以本地上传。
- **保留期**：文字永久保留；音频保留 7 天，到期只删音频。
- **默认上限**（都可以用环境变量调）：单个视频 3 小时，上传 4 GiB，每人同时 3 个转录任务，worker 并发 2，单个任务最长 90 分钟。
- **迁移**：旧 VT 不迁移数据。
