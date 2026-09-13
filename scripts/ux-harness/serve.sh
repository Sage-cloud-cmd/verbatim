#!/usr/bin/env bash
# 前台启动隔离验证服务器（不含转录 worker）。一般不要直接跑这个，用 restart.sh。
#
# 端口 8814（正式服务用 8765，绝不能碰）。数据目录固定在 harness/data/，
# 是全新的临时目录，不是仓库里的真实 data/。
#
# 为什么不起 videotranscriber.jobs.transcription_worker：
# - 种子任务的 processing/success/failed 状态由 seed.py 直接写库模拟，不依赖真实转录；
# - 没有真实媒体文件，worker 认领到任务后会因文件缺失而报错，污染任务状态；
# - 页面/并发/权限/暗色/触屏这些验证目标都不需要真的跑完一次转录。
# 如果之后要验证「排队位次」「worker 心跳」「实际转录进度」这类必须有真 worker 的场景，
# 再单独按需拉起 videotranscriber.jobs.transcription_worker，同样指向 harness/data/。
set -euo pipefail
HARNESS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$HARNESS_DIR/repo"
DATA_DIR="$HARNESS_DIR/data"
MAIN_VENV_PY="/Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python"

mkdir -p "$DATA_DIR"

export VIDEO_TRANSCRIBER_DATA_DIR="$DATA_DIR"
export VIDEO_TRANSCRIBER_HOST="127.0.0.1"
export VIDEO_TRANSCRIBER_PORT="8814"
export VIDEO_TRANSCRIBER_COOKIE_SECURE="0"       # 纯 http 验证，没有 https，登录态需要能带上
export VIDEO_TRANSCRIBER_ADMIN_EMAIL="owner@example.test"
export VIDEO_TRANSCRIBER_ADMIN_PASSWORD="probe-pass-12345"
export VIDEO_TRANSCRIBER_QUEUE_LIMIT="${VIDEO_TRANSCRIBER_QUEUE_LIMIT:-10}"
export TRANSCRIBE_ACTIVE_LIMIT_PER_USER="${TRANSCRIBE_ACTIVE_LIMIT_PER_USER:-3}"
export TRANSCRIBE_WORKERS="${TRANSCRIBE_WORKERS:-1}"
export SUMMARY_WORKERS="${SUMMARY_WORKERS:-1}"
export SUMMARY_ACTIVE_LIMIT_PER_USER="${SUMMARY_ACTIVE_LIMIT_PER_USER:-1}"
export SUMMARY_QUEUE_LIMIT="${SUMMARY_QUEUE_LIMIT:-10}"
# 共享 AI 配置留空：默认不连任何真实/伪造 AI 网络，需要时按第 5 节单独设置。
unset AI_API_KEY AI_BASE_URL AI_MODEL || true

cd "$REPO"
exec "$MAIN_VENV_PY" -m uvicorn videotranscriber.web.application:app \
  --host "$VIDEO_TRANSCRIBER_HOST" --port "$VIDEO_TRANSCRIBER_PORT"
