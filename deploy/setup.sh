#!/usr/bin/env bash
# Video Transcriber 服务器初始化脚本(Ubuntu 22.04/24.04, ARM/x86 通用)
# 在项目根目录以最终运行服务的普通用户执行: bash deploy/setup.sh
set -euo pipefail

if [ ! -f videotranscriber/web/application.py ]; then
  echo "请在项目根目录运行: bash deploy/setup.sh" >&2
  exit 1
fi

PROJECT_DIR="$(pwd -P)"
APP_USER="${APP_USER:-${SUDO_USER:-$(id -un)}}"
# 单元里的 ReadWritePaths 要放行 faster-whisper 的模型缓存,它在运行账号的家目录下。
HOME_DIR="$(getent passwd "${APP_USER}" | cut -d: -f6)"
[ -n "${HOME_DIR}" ] || { echo "取不到 ${APP_USER} 的家目录" >&2; exit 1; }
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
.venv/bin/pip install -r requirements.txt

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


def unquote(value: str) -> str:
    """按 systemd 读 EnvironmentFile 的方式剥掉成对引号。

    systemd 对 EnvironmentFile 的值会做引号剥离，服务真正拿到的是去引号后的字符串。
    这里必须跟它看到同一个值，否则 ADMIN_EMAIL="you@example.com" 会带着引号进来，
    与任何样例值都不相等，于是整道闸门被一对引号绕过去。
    """
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]
    return value


path = Path(sys.argv[1])
values = {}
for raw in path.read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    key, value = line.split("=", 1)
    values[key.strip()] = unquote(value)

# RFC 2606 / RFC 6761 把这些域名永久保留给文档和测试，注册局不会把它们发给任何人。
# 所以「邮箱落在这些域名下」等价于「这是模板里没改的占位值」——不存在误伤真实站长的可能。
# 写成域名规则而不是逐个枚举样例字符串：以后再加一份配置模板，只要它的样例邮箱照惯例
# 用保留域名，就自动被这道闸门盖住，不需要有人记得回来同步这里。
RESERVED_DOMAINS = ("example.com", "example.net", "example.org")
RESERVED_SUFFIXES = (".example", ".test", ".invalid", ".localhost")


def is_sample_email(address: str) -> bool:
    """这个邮箱是不是落在「永远注册不到」的保留域名下。

    只判域名这一类。邮箱语法合不合法(有没有 @、域名带不带点号)不归这里管，那是
    应用启动时 videotranscriber/domain/email.py 的 normalize_email 的职责：
    admin@localhost 这类地址由那道闸门拦，本函数不重复实现，也就不会与它冲突。
    """
    _, at, domain = address.rpartition("@")
    if not at:
        return False
    domain = domain.strip().rstrip(".").lower()
    if not domain:
        return False
    if domain in RESERVED_DOMAINS:
        return True
    if any(domain.endswith("." + reserved) for reserved in RESERVED_DOMAINS):
        return True
    return domain.endswith(RESERVED_SUFFIXES)


email = values.get("VIDEO_TRANSCRIBER_ADMIN_EMAIL", "")
password = values.get("VIDEO_TRANSCRIBER_ADMIN_PASSWORD", "")
bad_passwords = {"", "CHANGE_ME_TO_A_STRONG_UNIQUE_PASSWORD", "请改成只有你知道的强密码"}
errors = []
if not email or is_sample_email(email):
    errors.append(
        "请设置 VIDEO_TRANSCRIBER_ADMIN_EMAIL 为你自己的真实邮箱"
        f"(当前是 {email!r}；example.com/.test/.invalid 等保留域名只供文档举例，收不到信)"
    )
if password in bad_passwords or len(password) < 10:
    errors.append("请设置至少 10 个字符、且从未在别处使用过的 VIDEO_TRANSCRIBER_ADMIN_PASSWORD")
if errors:
    print(".env 尚未完成安全配置：", file=sys.stderr)
    for error in errors:
        print(f"  - {error}", file=sys.stderr)
    raise SystemExit(2)
PY

# 在服务账号下创建主密钥；ProtectHome=read-only 的服务不能首次写入家目录。
# 脚本只读取路径配置、不输出密钥；已有文件绝不覆盖。
sudo -u "$APP_USER" env HOME="$HOME_DIR" VT_SECRET_KEY_FILE="${VT_SECRET_KEY_FILE:-}" \
  "$PROJECT_DIR/.venv/bin/python" "$PROJECT_DIR/scripts/prepare_secret_key.py" --env-file "$PROJECT_DIR/.env"

echo "==> [4/5] 预下载所选转录模型"
.venv/bin/python - .env <<'PY'
from pathlib import Path
import os
import subprocess
import sys

# 只保留模型准备需要的非敏感配置；不 source EnvironmentFile。
model_keys = {"TRANSCRIBE_ENGINE", "WHISPER_MODEL", "SENSEVOICE_DIR"}
values = {}
for raw in Path(sys.argv[1]).read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    key, value = line.split("=", 1)
    if key.strip() not in model_keys:
        continue
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        value = value[1:-1]
    values[key.strip()] = value

engine = values.get("TRANSCRIBE_ENGINE", "faster-whisper")
if engine not in {"faster-whisper", "sensevoice"}:
    raise SystemExit("TRANSCRIBE_ENGINE 只支持 faster-whisper|sensevoice")
if engine == "faster-whisper":
    from faster_whisper import WhisperModel
    WhisperModel(values.get("WHISPER_MODEL") or "small", device="cpu", compute_type="int8")
    print("Whisper 模型已就绪", flush=True)
if engine == "sensevoice":
    subprocess.run([
        sys.executable, "scripts/prepare_sensevoice.py", "--directory",
        values.get("SENSEVOICE_DIR") or "data/models/sensevoice",
    ], check=True)
# 使用与启动/health 相同的检查，不将凭据复制到子进程或输出。
os.environ["TRANSCRIBE_ENGINE"] = engine
os.environ["SENSEVOICE_DIR"] = values.get("SENSEVOICE_DIR", "data/models/sensevoice")
from videotranscriber.infrastructure.storage import capabilities
if not all(capabilities().values()):
    raise SystemExit("转录依赖未就绪，请检查 requirements.txt、ffmpeg 和模型目录")
PY

echo "==> [5/5] 安装 systemd 单元：Web + worker 常驻服务，以及每日数据库备份"
for unit in "${UNITS[@]}"; do
  sed -e "s|@APP_USER@|${APP_USER}|g" -e "s|@PROJECT_DIR@|${PROJECT_DIR}|g" \
      -e "s|@HOME_DIR@|${HOME_DIR}|g" \
    "deploy/${unit}" | sudo tee "${SYSTEMD_DIR}/${unit}" >/dev/null
done
sudo systemctl daemon-reload
sudo systemctl enable "${SERVICES[@]}"
# 必须是 restart 不是 `enable --now`:后者对已经在运行的服务什么都不做,
# 于是「单元已经换成新路径、进程还在跑旧代码」——2026-09-13 就这么踩过一次,
# 当时旧入口文件已被 git 删除,服务表面正常但一重启就起不来。
sudo systemctl restart "${SERVICES[@]}"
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
