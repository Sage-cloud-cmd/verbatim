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
.venv/bin/python -m pytest -q      # 514 个用例，约 50s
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

## 当前待办（按「让用户用起来」的优先级）

1. 部署到甲骨文服务器（尚未部署）
2. 邀请码注册，替代「注册后等站长手动批准且无通知」
3. 排队位次 + 预计完成时间（现在前后端都没有）
4. 转录完成的浏览器通知（现在完全没有）
5. 每用户并发配额（`QUEUE_LIMIT` 目前是全局 10，一人可堵死全场）
6. 首次登录塞一个示例任务；浏览器端先抽音频再上传
