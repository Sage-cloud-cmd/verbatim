#!/usr/bin/env bash
# Video Transcriber 服务器初始化脚本(Ubuntu 22.04/24.04, ARM/x86 通用)
# 在项目根目录以最终运行服务的普通用户执行: bash deploy/setup.sh
set -euo pipefail

if [ ! -f app.py ]; then
  echo "请在项目根目录运行: bash deploy/setup.sh" >&2
  exit 1
fi

PROJECT_DIR="$(pwd -P)"
APP_USER="${SUDO_USER:-$(id -un)}"
SYSTEMD_DIR="/etc/systemd/system"
SERVICES=(video-transcriber-worker.service video-transcriber.service)

echo "==> [1/5] 安装系统依赖 (ffmpeg / python3-venv)"
sudo apt-get update -y
sudo apt-get install -y ffmpeg python3-venv python3-pip

echo "==> [2/5] 创建虚拟环境并安装 Python 依赖"
if [ ! -d .venv ]; then
  python3 -m venv .venv
fi
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt faster-whisper

echo "==> [3/5] 准备共享 .env 配置"
if [ ! -f .env ]; then
  cp deploy/env.example .env
  echo "    已生成 .env —— 必须编辑它设置访问密码: nano .env"
else
  echo "    .env 已存在,跳过"
fi

echo "==> [4/5] 预下载 Whisper 模型(small,首次约几百 MB)"
.venv/bin/python - <<'PY'
from faster_whisper import WhisperModel
WhisperModel("small", device="cpu", compute_type="int8")
print("small 模型已就绪")
PY

echo "==> [5/5] 安装并启动 Web + worker systemd 服务"
for service in "${SERVICES[@]}"; do
  sed -e "s|@APP_USER@|${APP_USER}|g" -e "s|@PROJECT_DIR@|${PROJECT_DIR}|g" \
    "deploy/${service}" | sudo tee "${SYSTEMD_DIR}/${service}" >/dev/null
done
sudo systemctl daemon-reload
sudo systemctl enable --now "${SERVICES[@]}"
sudo systemctl --no-pager --full status "${SERVICES[@]}"

echo
echo "完成。两个生产服务已安装并启动。接下来:"
echo "  1) nano .env 设置密码及 TRANSCRIBE_WORKERS=1..3，然后 sudo systemctl restart ${SERVICES[*]}"
echo "  2) 开放 8765 端口(甲骨文安全列表 + iptables，见 deploy/DEPLOY.md)"
echo "  3) curl http://127.0.0.1:8765/api/health，确认 ok=true 且 worker.ok=true"
echo "  4) 查看日志: journalctl -u video-transcriber -u video-transcriber-worker -f"
