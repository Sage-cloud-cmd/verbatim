#!/usr/bin/env bash
# kill 旧的隔离服务器（如果有）、后台重启、轮询 /api/health 直到就绪。
#
# 用法: bash restart.sh
# 日志: harness/serve.log
# pid:  harness/serve.pid
#
# 注意：/api/health 在没有独立转录 worker 时，响应体里的顶层 "ok" 会是 false
# （worker.ok=false），这是预期行为——本环境默认不起 transcription_worker（理由见
# serve.sh 顶部注释）。这里只等 HTTP 200，不等 ok:true。
set -euo pipefail
HARNESS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="$HARNESS_DIR/serve.pid"
LOG_FILE="$HARNESS_DIR/serve.log"
HEALTH_URL="http://127.0.0.1:8814/api/health"

if [[ -f "$PID_FILE" ]]; then
  old_pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [[ -n "$old_pid" ]] && kill -0 "$old_pid" 2>/dev/null; then
    echo "停止旧进程 pid=$old_pid"
    kill "$old_pid" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$old_pid" 2>/dev/null || break
      sleep 0.2
    done
    kill -9 "$old_pid" 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
fi

nohup bash "$HARNESS_DIR/serve.sh" > "$LOG_FILE" 2>&1 &
new_pid=$!
echo "$new_pid" > "$PID_FILE"
echo "已启动 pid=${new_pid}，等待 /api/health 就绪..."

ready=0
for i in $(seq 1 60); do
  if curl -fsS -o /dev/null "$HEALTH_URL"; then
    ready=1
    break
  fi
  if ! kill -0 "$new_pid" 2>/dev/null; then
    echo "进程已退出，启动失败。日志:" >&2
    tail -n 60 "$LOG_FILE" >&2 || true
    exit 1
  fi
  sleep 0.5
done

if [[ "$ready" != "1" ]]; then
  echo "等待超时，/api/health 未就绪。日志:" >&2
  tail -n 60 "$LOG_FILE" >&2 || true
  exit 1
fi

echo "就绪: $HEALTH_URL"
curl -fsS "$HEALTH_URL"
echo
