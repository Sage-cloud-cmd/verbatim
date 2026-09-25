# VideoTranscriber

把视频/音频转成可检索、可跳转的文字稿，并在其上生成笔记、思维导图和问答。支持 B 站、抖音、小鹅通、YouTube 链接（部分平台通过 Chrome 扩展在用户浏览器里取材）以及本地上传。

## 本地运行

```bash
bash start_local.sh --check   # 只检查依赖和端口
bash start_local.sh           # 启动 Web + 独立转录 worker，默认 http://127.0.0.1:8765
```

需要 `.venv`（按 `requirements.txt` 安装）、`ffmpeg`/`ffprobe`。本机配置写在 `.env.local`（模板见 `.env.local.example`）；本地 SenseVoice 模型用 `scripts/prepare_sensevoice.py` 准备。

## 目录结构

```
videotranscriber/        后端 Python 包（FastAPI）
  api/routes/            HTTP 路由：参数、权限、状态码、调用编排；不写 SQL
  api/schemas.py         Pydantic 请求/响应模型
  domain/                不依赖框架的业务规则（错误分类、重试规则、媒体限制等）
  services/              用例与业务流程：转录、AI 笔记/问答/翻译/术语校正、导出、鉴权、模型配置
  repositories/          按功能划分的数据访问
  infrastructure/        数据库与表结构、数据目录、运行环境、密钥、HTTP 限制
  integrations/          外部平台适配：B 站、抖音、小鹅通、百炼/OpenAI 兼容语音识别
  jobs/                  后台执行进程（transcription_worker）
  web/                   应用组装、中间件、生命周期、静态页面服务（入口 application.py）

frontend/                前端源码（React + TypeScript + Vite）
  index.html             单页应用入口；工作台、任务详情、登录、后台四页由 src/app/router.tsx 切换（kitchen.html 是只在 npm run dev 下出现的组件预览页）
  src/                   按功能分目录：app（路由与底座）、workbench、detail、player、transcript、notes、mindmap、chat、admin、dialogs、api 等
  tests/                 前端纯逻辑测试（node --test）
static/app/              前端构建产物，必须入库（服务器上不构建）
static/favicon.svg       站点图标

extension/               Chrome 扩展：识别当前视频或粘贴链接，导入 YouTube、B 站、抖音、小鹅通；与站点配对
  tests/                 扩展测试（node --test）

tests/                   后端测试（pytest）；根目录 conftest.py 强制把数据目录改到临时目录
scripts/                 维护脚本
  prepare_sensevoice.py  准备本地 SenseVoice（sherpa-onnx）模型文件
  prepare_secret_key.py  生成服务用的 Fernet 密钥（已有则不覆盖）
  package_extension.sh   打包扩展 zip 到 dist/
  ai_timing_report.py    汇总 VIDEO_TRANSCRIBER_AI_TIMING=1 时记录的 AI 调用耗时
  ux-harness/            隔离的浏览器验证环境（CDP 无头 Chrome、种子数据、mock AI、冒烟脚本）；用法见其 README，审计标准见 UX-RUBRIC.md
deploy/                  服务器部署：systemd 单元、备份、setup/update/ship 脚本、反向代理与 fail2ban 配置；说明见 DEPLOY.md

data/                    运行数据（数据库、上传、导出、模型、备份），不入库，测试不得指向这里
dist/                    扩展打包产物，不入库
```

根目录的 `AGENTS.md` / `CLAUDE.md`（内容相同）是给编码代理的协作与目录规则，`HANDOFF.md` 记录当前任务的交接状态。

## 验证

```bash
.venv/bin/python -m pytest -q
node --test extension/tests/*.test.js
npm test                     # 前端逻辑测试
npm run build                # 类型检查 + 构建到 static/app/
curl -fsS http://127.0.0.1:8765/api/health
```
