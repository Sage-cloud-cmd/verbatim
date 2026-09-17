#!/usr/bin/env bash
# 服务器更新脚本 —— 在服务器项目根目录执行：bash deploy/update.sh
#
# 顺序：备份数据库 → 拉取代码 → 按需装依赖 → 重启双服务 → 健康检查。
# 健康检查不通过会自动回滚到更新前的提交并重启，尽量不把服务留在坏状态。
#
# 不会碰的东西（它们不在 git 里，见 .gitignore）：
#   .env、data/app.db、data/uploads、data/exports、data/backups
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$PROJECT_DIR"

SERVICES=(video-transcriber-worker.service video-transcriber.service)
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8765/api/health}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}"   # worker 要 import faster_whisper，首次可能很慢

say() { printf '\n==> %s\n' "$1"; }
die() { printf '\n!! %s\n' "$1" >&2; exit 1; }

# /api/health 的响应里有多个 "ok"：顶层一个，worker 里还有一个。
# 用 grep 找 '"ok": true' 会在「ffmpeg 坏了但 worker 心跳正常」时匹配到 worker 那个，
# 把坏部署误判成健康、不回滚。所以必须解析 JSON 只认顶层。
is_healthy() {
  printf '%s' "$1" | .venv/bin/python -c 'import json,sys
try:
    sys.exit(0 if json.load(sys.stdin).get("ok") is True else 1)
except Exception:
    sys.exit(1)' 2>/dev/null
}

# ── 前置检查 ────────────────────────────────────────────────
[ -f videotranscriber/web/application.py ] || die "请在项目根目录运行：bash deploy/update.sh"
git rev-parse --git-dir >/dev/null 2>&1 || die "这里不是 git 仓库。请先按 README 用 git clone 部署，再用本脚本更新。"

if [ -n "$(git status --porcelain)" ]; then
  echo "服务器上有未提交的本地改动："
  git status --short
  die "先处理掉这些改动（git stash 或 git checkout -- <文件>），否则 pull 会冲突。"
fi

BEFORE="$(git rev-parse HEAD)"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
echo "当前分支 ${BRANCH}，提交 ${BEFORE:0:8}"

# ── 1. 先备份，再动任何东西 ──────────────────────────────────
say "[1/5] 备份数据库"
bash deploy/backup_db.sh

# ── 2. 拉取代码 ─────────────────────────────────────────────
say "[2/5] 拉取代码"
git fetch --prune origin
if [ "$(git rev-parse HEAD)" = "$(git rev-parse "origin/$BRANCH")" ]; then
  echo "已是最新，无需更新。"
  exit 0
fi
git log --oneline "HEAD..origin/$BRANCH" | sed 's/^/    /'
git merge --ff-only "origin/$BRANCH" || die "无法快进合并。服务器上可能有本地提交，请手工处理。"
AFTER="$(git rev-parse HEAD)"

# ── 3. 依赖只在 requirements.txt 变化时才装 ──────────────────
say "[3/5] 检查依赖"
if git diff --name-only "$BEFORE" "$AFTER" | grep -qx 'requirements.txt'; then
  echo "requirements.txt 有变化，正在安装…"
  .venv/bin/pip install -q -r requirements.txt faster-whisper
else
  echo "requirements.txt 未变，跳过。"
fi

# 由服务账号准备独立主密钥；读取 EnvironmentFile 的路径设置，绝不覆盖已有密钥。
APP_USER="${APP_USER:-${SUDO_USER:-$(id -un)}}"
HOME_DIR="$(getent passwd "$APP_USER" | cut -d: -f6)"
[ -n "$HOME_DIR" ] || die "取不到服务账号家目录"
sudo -u "$APP_USER" env HOME="$HOME_DIR" VT_SECRET_KEY_FILE="${VT_SECRET_KEY_FILE:-}" \
  "$PROJECT_DIR/.venv/bin/python" "$PROJECT_DIR/scripts/prepare_secret_key.py" --env-file "$PROJECT_DIR/.env"

# ── 4. 按改动范围决定重启什么 ───────────────────────────────
# 页面 HTML 是每次请求现读磁盘的(web/static_site.py 的 render_page),资源指纹按
# mtime 重算。所以「只改了前端」时 pull 完就生效,重启纯属白等 worker 重新加载模型。
say "[4/5] 按改动范围重启"
CHANGED="$(git diff --name-only "$BEFORE" "$AFTER")"
needs_units=0
needs_restart=0
printf '%s\n' "$CHANGED" | grep -qE '^deploy/(.*\.service|.*\.timer|setup\.sh)$' && needs_units=1
printf '%s\n' "$CHANGED" | grep -qE '^(videotranscriber/|requirements\.txt$|conftest\.py$)' && needs_restart=1

if [ "$needs_units" = 1 ]; then
  echo "    systemd 单元或 setup.sh 有变化 → 重装单元并重启"
  # setup.sh 自己会 daemon-reload 并 restart;单元漂移必须走它,否则会出现
  # 「单元指向新路径、进程还在跑旧代码」。
  bash deploy/setup.sh
elif [ "$needs_restart" = 1 ]; then
  echo "    后端代码或依赖有变化 → 重启两个服务"
  sudo systemctl restart "${SERVICES[@]}"
else
  echo "    只改了前端/文档 → 不重启,拉取即生效"
fi

# ── 5. 健康检查，不通过就回滚 ───────────────────────────────
say "[5/5] 健康检查（最多等 ${HEALTH_TIMEOUT}s）"
deadline=$((SECONDS + HEALTH_TIMEOUT))
healthy=0
while [ $SECONDS -lt $deadline ]; do
  body="$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null || true)"
  if [ -n "$body" ] && is_healthy "$body"; then
    healthy=1
    break
  fi
  sleep 3
done

if [ "$healthy" != 1 ]; then
  printf '\n健康检查失败。最后一次响应：\n%s\n' "${body:-（无响应）}"
  say "正在回滚到 ${BEFORE:0:8}"
  git reset --hard "$BEFORE"
  sudo systemctl restart "${SERVICES[@]}"
  echo "已回滚并重启。数据库备份在 data/backups/，本次未做任何数据迁移。"
  echo "排查：journalctl -u video-transcriber -u video-transcriber-worker -n 80 --no-pager"
  exit 1
fi

version="$(printf '%s' "$body" | sed -n 's/.*"version":[[:space:]]*"\([^"]*\)".*/\1/p')"
printf '\n更新完成：%s → %s%s\n' "${BEFORE:0:8}" "${AFTER:0:8}" "${version:+（版本 ${version}）}"
echo "健康检查通过，worker 正常。"
