#!/usr/bin/env bash
# 本地一键启动。用法: bash start_local.sh；仅检查: bash start_local.sh --check
set -euo pipefail
cd "$(dirname "$0")"

# 只读取本机专用配置，不读取生产部署使用的 .env。
config_file="${START_LOCAL_CONFIG:-.env.local}"
if [[ -n "$config_file" && -f "$config_file" ]]; then
  set -a
  # shellcheck disable=SC1090
  . "$config_file"
  set +a
fi

# GUI/受限启动环境常不继承 Homebrew PATH；保留调用方 PATH，并补充常见目录。
tool_paths="${VIDEO_TRANSCRIBER_TOOL_PATHS:-/opt/homebrew/bin:/usr/local/bin}"
export PATH="${tool_paths}:${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}"
for tool in ffmpeg ffprobe; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "缺少运行依赖: $tool（可通过 VIDEO_TRANSCRIBER_TOOL_PATHS 指定目录）" >&2
    exit 1
  }
done

if [[ ! -x .venv/bin/python ]]; then
  echo "缺少虚拟环境: .venv/bin/python（请先创建 venv 并安装 requirements.txt）" >&2
  exit 1
fi
export TRANSCRIBE_ENGINE="${TRANSCRIBE_ENGINE:-faster-whisper}"
export WHISPER_MODEL="${WHISPER_MODEL:-large-v3-turbo}"
# Do not assume a spoken language; an explicit prompt can supply names/terms.
export WHISPER_INITIAL_PROMPT="${WHISPER_INITIAL_PROMPT-}"
# Keep sentence alignment enabled independently of the optional vocabulary hint.
export WHISPER_WORD_TIMESTAMPS="${WHISPER_WORD_TIMESTAMPS:-on}"
export WHISPER_DEVICE="${WHISPER_DEVICE:-cpu}"
export WHISPER_COMPUTE_TYPE="${WHISPER_COMPUTE_TYPE:-int8}"
export TRANSCRIBE_WORKERS="${TRANSCRIBE_WORKERS:-1}"
export AI_TIMEOUT_SECONDS="${AI_TIMEOUT_SECONDS:-120}"
export VIDEO_TRANSCRIBER_DATA_DIR="${VIDEO_TRANSCRIBER_DATA_DIR:-$PWD/data}"
export VIDEO_TRANSCRIBER_HOST="${VIDEO_TRANSCRIBER_HOST:-127.0.0.1}"
export VIDEO_TRANSCRIBER_PORT="${VIDEO_TRANSCRIBER_PORT:-8765}"

.venv/bin/python - <<'PY'
import sys
from videotranscriber.infrastructure.storage import capabilities

if not capabilities()["whisper"]:
    sys.exit("转录依赖未就绪：请安装 requirements.txt；sensevoice 还需在 SENSEVOICE_DIR "
             "准备 2024-07-17 版 model.int8.onnx、tokens.txt 和 silero_vad.onnx，"
             "并保留 Whisper 依赖用于语种回退。可运行 .venv/bin/python scripts/prepare_sensevoice.py。")
PY

# bind 探针只检测冲突，绝不终止端口所有者。
if ! .venv/bin/python - "$VIDEO_TRANSCRIBER_HOST" "$VIDEO_TRANSCRIBER_PORT" <<'PY'
import socket
import sys
host, raw_port = sys.argv[1:]
try:
    port = int(raw_port)
    if not 1 <= port <= 65535:
        raise ValueError
except ValueError:
    print(f"无效端口: {raw_port}", file=sys.stderr)
    raise SystemExit(2)
probe = socket.socket()
try:
    # Match uvicorn's reusable listener semantics. Without this, a recently
    # closed browser connection in FIN_WAIT_2 can be mistaken for a live owner.
    probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    probe.bind((host, port))
except OSError as exc:
    print(f"端口已被占用或无法绑定: {host}:{port} ({exc})", file=sys.stderr)
    raise SystemExit(1)
finally:
    probe.close()
PY
then
  exit 1
fi

if [[ "${1:-}" == "--check" ]]; then
  echo "本机运行检查通过: ffmpeg=$(command -v ffmpeg), ffprobe=$(command -v ffprobe), http://${VIDEO_TRANSCRIBER_HOST}:${VIDEO_TRANSCRIBER_PORT}, data=${VIDEO_TRANSCRIBER_DATA_DIR}"
  exit 0
fi
if [[ $# -gt 0 ]]; then
  echo "未知参数: $1（支持: --check）" >&2
  exit 2
fi

mkdir -p "$VIDEO_TRANSCRIBER_DATA_DIR"
worker_pid=""
cleanup() {
  if [[ -n "$worker_pid" ]] && kill -0 "$worker_pid" 2>/dev/null; then
    kill "$worker_pid"
    wait "$worker_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

.venv/bin/python -m videotranscriber.jobs.transcription_worker &
worker_pid=$!
sleep 0.2
if ! kill -0 "$worker_pid" 2>/dev/null; then
  wait "$worker_pid" || true
  echo "独立转录 worker 启动失败" >&2
  exit 1
fi

echo "启动 Video Transcriber → http://${VIDEO_TRANSCRIBER_HOST}:${VIDEO_TRANSCRIBER_PORT}（独立 worker=${TRANSCRIBE_WORKERS}，数据=${VIDEO_TRANSCRIBER_DATA_DIR}）"
.venv/bin/python -m uvicorn videotranscriber.web.application:app --host "$VIDEO_TRANSCRIBER_HOST" --port "$VIDEO_TRANSCRIBER_PORT"
