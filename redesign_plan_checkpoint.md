# VideoTranscriber 生产前端全量视觉落地执行检查点

## 1. 目标
按照设计规范 (`design.md`) 和设计原型 (`workbench-home-dark-v2.html`（已删除） / `videotranscriber-ui.css`（已删除） / `videotranscriber-detail.html`（已删除）)，全量重构 VideoTranscriber 生产前端页面与样式，并确保 576 个测试（含所有 UI 契约测试）100% 通过。

## 2. 核心架构与设计规范映射
- **色彩与基础系统 (`static/foundation.css`)**：
  - 采用 OKLCH 冷中性深色为 Default (`--bg-0: #10151c`, `--bg-1: #171d26`, `--bg-2: #1b2230`, `--surface-card: #171d26`)。
  - 晶透微边框 (`--border: rgba(255,255,255,0.08)`, `--border-strong: rgba(255,255,255,0.14)`)。
  - 核心主色 (`--accent-primary: #f26549`, `--theme-accent: #4fa3b3`, 青色/琥珀/玫瑰/翡翠状态色)。
  - 保留契约变量与类名：`--task-cols`, `--left-pane-size:43%`, `@media(hover:none) and (pointer:coarse)...`, `@media(prefers-reduced-motion:reduce)...`。
- **工作台首页 (`static/index.html` & `static/styles.css`)**：
  - 按照 `workbench-home-dark-v2.html`（已删除） 的结构和 AIHOT 沉浸式暗色工作台美学进行全量视觉升级。
  - 紧凑侧栏 / 顶部工具栏 / 真实四通路 Intake 面板（上传、链接、粘贴字幕、录音）/ 实时队列与文件中心。
  - 满足所有契约类名与 ID：`site-header`, `home-hero-stage`, `home-detail-shot`, `home-capabilities`, `home-closing`, `#view-new`, `#import-card`, `choose-file`, `terminal-prompt`, `drop-copy`, `extension-dialog`, `pair-extension` 等。
- **详情页 (`static/detail.html` & `static/detail.css`)**：
  - 黄金双工作面 (左侧证据区 40-42% + 右侧第二脑画布)。
  - 逐字稿时间轴、双语对照、分段折叠、AI 笔记、思维导图、随堂问答。
  - 保留全部 50 项契约断言（`biliMount`, `summary-job`, `task-title-form`, `filter-matches` 等）。

## 2026-08-30 Final V1.0 落地验证证据
- pytest: 576/576 passed
- 路由自检(带会话 cookie): / 200, /login 200, /tasks/ef1c0595... 200, /api/tasks 200, static foundation.css/styles.css/app.js 200
- 真实浏览器(CDP Page.captureScreenshot)截图: artifacts/e2e-screenshots/goal_home_20260830.png(2560x1238, 暗色, site-header+home-hero-stage), goal_detail_20260830.png(播放器+转录选项卡), goal_login_20260830.png(auth-stage)
- 服务: PID 59965 (bash start_local.sh, nohup), 127.0.0.1:8765 稳定监听
- 自启动 LaunchAgent 已写 ~/Library/LaunchAgents/com.adong.videotranscriber.plist 但当前 bootout：launchd 访问 ~/Documents 被 macOS TCC 拦截（Operation not permitted）。启用方法：系统设置→隐私与安全性→完全磁盘访问权限 添加 /bin/bash，然后 launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.adong.videotranscriber.plist（需先停手动进程避免端口冲突）
