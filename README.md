# Video Transcriber

把视频变成可以继续工作的知识：播放、逐字稿、AI 笔记和连续追问在同一个工作区里，
每个结论都能跳回它出现的那一秒。

FastAPI + SQLite + faster-whisper，自托管，多账号，站长审核制。

## 能做什么

| 导入方式 | 需要 Chrome 扩展 | 说明 |
|---|---|---|
| 上传视频/音频文件 | 否 | 本地文件直接转录 |
| B 站公开链接 | 否 | 下载音频后走 Whisper |
| 录制声音 | 否 | 浏览器内录音 |
| YouTube | 是 | 读取播放页已有字幕，不下载媒体 |
| 抖音 | 是 | 只提取独立音频轨元数据 |
| 小鹅通 | 是 | 只提取独立 MP3 地址 |

转录完成后：逐段编辑、AI 笔记与章节、多模板总结、翻译、基于全文的连续追问、
四种格式导出、Obsidian 写入。

## 本地开发

前置：Python 3.10+、ffmpeg、ffprobe。

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.local.example .env.local   # 填 AI_API_KEY 等本机配置
bash start_local.sh
```

打开 http://127.0.0.1:8765 。只做环境自检不启动服务：`bash start_local.sh --check`。

跑测试：

```bash
.venv/bin/python -m pytest -q
```

## 部署到服务器

完整步骤见 [deploy/DEPLOY.md](deploy/DEPLOY.md)（含甲骨文实例的两道防火墙、Caddy/HTTPS、
模型选型基准和上线前检查清单）。首次部署用 clone，不要用 scp：

```bash
git clone <你的仓库地址> ~/video-transcriber
cd ~/video-transcriber
bash deploy/setup.sh
nano .env          # 至少设置站长邮箱、站长密码、TRUSTED_PROXY=1
```

`setup.sh` 会装依赖、建虚拟环境、预下载模型、安装并启动三个 systemd 单元：
Web、转录 worker、每日数据库备份定时器。

### 日常更新

```bash
bash deploy/update.sh
```

备份数据库 → `git pull` → 按需装依赖 → 重启双服务 → 健康检查。
健康检查不过会自动回滚到更新前的提交并重启。工作区不干净时会在第一步就拒绝执行。

## 备份与恢复

数据库每天 04:05 自动热备份到 `data/backups/`，保留最近 14 份，
每份在写入后立刻做过 `integrity_check`。手动跑一次：

```bash
bash deploy/backup_db.sh
```

**恢复步骤**（会覆盖现有数据库，先确认要恢复哪一份）：

```bash
sudo systemctl stop video-transcriber video-transcriber-worker
gunzip -c data/backups/app-YYYYMMDD-HHMMSS.db.gz > /tmp/restore.db
python3 -c "import sqlite3;print(sqlite3.connect('/tmp/restore.db').execute('PRAGMA integrity_check').fetchone()[0])"
                                                     # 应输出 ok，不是 ok 就换一份备份
mv data/app.db data/app.db.before-restore            # 留一手，确认没问题再删
rm -f data/app.db-wal data/app.db-shm                # 旧 WAL 必须清掉
mv /tmp/restore.db data/app.db
sudo systemctl start video-transcriber-worker video-transcriber
```

> 本机备份只防误删和误覆盖，防不了磁盘故障或实例被回收。
> 建议再加一条异地拷贝（rclone / scp 到另一台机器或对象存储）。

## 目录结构

```
app.py                 FastAPI 应用与全部 HTTP 路由
worker.py              独立转录 worker（租约 + 心跳，与 Web 分进程）
storage.py             SQLite 数据层
auth.py                账号、会话、密码
media_pipeline.py      下载、转码、Whisper 转录
summary_exports.py     AI 总结、翻译、问答与导出
platform_urls.py       平台链接识别与归一化
bilibili_source.py     B 站通路
douyin_browser_source.py / xiaoe_browser_source.py
                       抖音、小鹅通的浏览器侧导入
static/                前端（原生 JS，无构建步骤）
extension/             Chrome MV3 扩展，见 extension/README.md
deploy/                部署、更新、备份脚本与 systemd 单元
tests/                 pytest 测试
design.md              视觉设计规范
```

## 不在版本库里的东西

以下由 `.gitignore` 排除，**部署时不会被 `git pull` 覆盖**：

- `.env` / `.env.local` —— API key 与站长密码
- `data/app.db*` —— 用户账号、任务、转录、笔记（含 WAL 伴生文件）
- `data/uploads/`、`data/exports/`、`data/backups/` —— 媒体与备份
- `*.bak-*`、`artifacts/` —— 手工备份副本与设计评审截图，仅存在于本机

当前版本 0.25.5。
