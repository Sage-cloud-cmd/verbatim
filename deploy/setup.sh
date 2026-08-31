#!/usr/bin/env bash
# Video Transcriber 服务器初始化脚本(Ubuntu 22.04/24.04, ARM/x86 通用)
# 在项目根目录以最终运行服务的普通用户执行: bash deploy/setup.sh
set -euo pipefail

if [ ! -f videotranscriber/web/application.py ]; then
  echo "请在项目根目录运行: bash deploy/setup.sh" >&2
  exit 1
fi

PROJECT_DIR="$(pwd -P)"
APP_USER="${SUDO_USER:-$(id -un)}"
SYSTEMD_DIR="/etc/systemd/system"
SERVICES=(video-transcriber-worker.service video-transcriber.service)
# 全部需要渲染的 systemd 单元：两个常驻服务 + 备份任务与其定时器
UNITS=("${SERVICES[@]}" video-transcriber-backup.service video-transcriber-backup.timer)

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
  echo "    已生成 .env。请先编辑站长邮箱和强密码，再重新运行本脚本：nano .env" >&2
  exit 2
else
  echo "    .env 已存在,跳过"
fi

# .env 是 systemd 的 EnvironmentFile，不在此处 source，避免把配置值当 shell 代码执行。
# 首次启动若带着样例值，会创建一个可被猜到的管理员账号；宁可中止，也绝不带病上线。
.venv/bin/python - .env <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
values = {}
for raw in path.read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    key, value = line.split("=", 1)
    values[key.strip()] = value.strip()

email = values.get("VIDEO_TRANSCRIBER_ADMIN_EMAIL", "")
password = values.get("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", "")
bad_passwords = {"", "CHANGE_ME_TO_A_STRONG_UNIQUE_PASSWORD", "请改成只有你知道的强密码"}
errors = []
if not email or email == "you@example.com":
    errors.append("请设置 VIDEO_TRANSCRIBER_ADMIN_EMAIL 为你自己的邮箱")
if password in bad_passwords or len(password) < 10:
    errors.append("请设置至少 10 个字符、且从未在别处使用过的 VIDEO_TRANSCRIBER_ADMIN_PASSWORD")
if errors:
    print(".env 尚未完成安全配置：", file=sys.stderr)
    for error in errors:
        print(f"  - {error}", file=sys.stderr)
    raise SystemExit(2)
PY

echo "==> [4/5] 预下载 Whisper 模型(small,首次约几百 MB)"
.venv/bin/python - <<'PY'
from faster_whisper import WhisperModel
WhisperModel("small", device="cpu", compute_type="int8")
print("small 模型已就绪")
PY

echo "==> [5/5] 安装 systemd 单元：Web + worker 常驻服务，以及每日数据库备份"
for unit in "${UNITS[@]}"; do
  sed -e "s|@APP_USER@|${APP_USER}|g" -e "s|@PROJECT_DIR@|${PROJECT_DIR}|g" \
    "deploy/${unit}" | sudo tee "${SYSTEMD_DIR}/${unit}" >/dev/null
done
sudo systemctl daemon-reload
sudo systemctl enable --now "${SERVICES[@]}"
# backup.service 是 oneshot，由 timer 触发，只 enable timer 本身
sudo systemctl enable --now video-transcriber-backup.timer
sudo systemctl --no-pager --full status "${SERVICES[@]}"

echo
echo "==> 立即跑一次备份，确认这条链路真的通"
sudo systemctl start video-transcriber-backup.service
sudo systemctl --no-pager --full status video-transcriber-backup.service || true

echo
echo "完成。两个生产服务已安装并启动，数据库每天 04:05 自动备份。接下来:"
echo "  1) 如需改 .env（例如调整 WHISPER_MODEL），同时重启: sudo systemctl restart ${SERVICES[*]}"
echo "  2) 开放 80/443 端口并装 Caddy(甲骨文安全列表 + iptables，见 deploy/DEPLOY.md)"
echo "  3) curl http://127.0.0.1:8765/api/health，确认 ok=true 且 worker.ok=true"
echo "  4) 查看日志: journalctl -u video-transcriber -u video-transcriber-worker -f"
echo "  5) 确认备份: ls -la data/backups/ 且 systemctl list-timers video-transcriber-backup.timer"
echo "  6) 以后更新代码用: bash deploy/update.sh(会先备份再拉取)"
