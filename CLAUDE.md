# 视频转录工作台

本地 Whisper 转录 → 分段阅读 + AI 笔记 + 连续追问 → 导出/Obsidian。
代码在本目录，端口 8765，版本见 `app.py` 顶部 `VERSION`。

## 单一事实来源

`~/Documents/ObsidianRepos/阿栋知识库/01  项目-Project/视频转录工作台/HANDOFF.md`
（含启动指南、播放形态定案矩阵、坑清单）。**接手先读它，别凭记忆。**
视觉规范见本目录 `design.md`，部署见 `deploy/DEPLOY.md`。

## 架构

Web 与转录是**两个进程**：`app.py`（uvicorn，只接请求和排队）+ `worker.py`
（租约 + 心跳，执行下载与转录）。**改后端要同时重启两个**，只重启 uvicorn 不生效。

`TRANSCRIBE_WORKERS` 是唯一的转录并发槽变量，只允许 1..3；2 核服务器保持 1。

## 已定案，别再翻烧饼

- **不做 DNS-based SSRF 校验**：用户用 Clash Fake-IP，`getaddrinfo` 会把
  youtube/抖音解析成 198.18.x 保留段而误杀正常地址。现行方案是只拦 IP 字面量
  （含整数/十六进制/短式写法），出站方向用禁重定向 opener 兜底。
  见 `media_pipeline.py:80` 与 `app.py:560` 的「坑①」注释。
- **B 站播放「页内画面 / 丝滑联动 / 零存储」三选二**已定案。
- **YouTube 不在服务器端抓取**：只经用户自己的 Chrome 扩展读取播放页已有字幕。
  服务器不下载 YouTube 媒体、不配 Supadata 也能用。
- **抖音 / 小鹅通只取独立音频轨元数据**，签名 URL 只在当前请求内存中流转，
  不写数据库、不落盘留存。完整 API 响应和浏览器会话不出页面主世界。
- 扩展权限不含 `cookies` / `tabCapture` / `offscreen`，不要为省事加回来。

## 测试

```bash
.venv/bin/python -m pytest -q      # 556 个用例，约 57s
```

`conftest.py` 会**无条件**把数据目录改写成临时目录并 fail-closed 校验。
不要改成 `setdefault`——本项目曾因此在真实数据上跑 `DELETE FROM tasks`，
真实丢过一次转录数据。

## 部署与更新

服务器用 **git clone**，不要 scp（会覆盖服务器上的 `data/app.db`）。

```bash
bash deploy/update.sh      # 备份 → pull → 装依赖 → 重启 → 健康检查，失败自动回滚
bash deploy/backup_db.sh   # 手动热备份；另有 systemd timer 每天 04:05 自动跑
```

`.env`、`data/` 不在仓库里，`git pull` 不会碰它们。

## 队列的三道闸与两个数字

- `QUEUE_LIMIT`（默认 10）管**服务器吃不吃得下**；
  `TRANSCRIBE_ACTIVE_LIMIT_PER_USER`（默认 3）管**一个人不能占满全场**。
  两者都在 `ensure_intake_capacity()` 里，全局先判、每人后判——
  服务器整体满了要报「队列已满」，而不是让人以为只是自己传多了。
- **排队位次**（`queue_position`）与 **worker 领取顺序**（`claim_next_task`）
  必须用同一套 `ORDER BY`。改了一处不改另一处，界面说的「第 2 位」就会和实际顺序对不上。
- **预计时间**（`queue_eta_seconds`）来自本机历史：最近 20 次真实转录的
  「耗时 ÷ 媒体时长」中位数。字幕导入任务几乎瞬间完成，已在 SQL 里排除，
  混进去会把速度估得快得离谱。时长未解析出来的任务标 `queue_duration_known=false`，
  前端说「解析中」而不是编一个分钟数。

## 当前待办（按「让用户用起来」的优先级）

1. **部署到甲骨文服务器（尚未部署）**——现在只剩这一步挡在「朋友能用」前面
2. 首次登录塞一个示例任务；浏览器端先抽音频再上传
