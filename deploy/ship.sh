#!/usr/bin/env bash
# 一条命令发布：在开发机上跑 —— bash deploy/ship.sh
#
# 顺序：构建前端 → 确认产物与源码同步 → 跑四套测试 → 推送 → 服务器 update.sh。
#
# 为什么必须由它构建：static/app/ 是入库的构建产物（服务器上没有 Node）。
# 改了 frontend/ 却忘了构建时，四套测试**全都会通过**——它们只断言产物存在、
# HTML 引用了它们，不检查内容新不新。于是线上静默跑着旧界面。
# 这个脚本先构建再检查工作区是否变脏，让「忘记构建」不可能被发布出去。
#
# 服务器连接信息不进仓库。首次用之前建 deploy/.ship.local（已在 .gitignore）：
#   VT_SSH_HOST=ubuntu@你的服务器IP
#   VT_SSH_KEY=$HOME/.ssh/你的私钥
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
[ -f videotranscriber/web/application.py ] || { echo "请在项目根目录运行" >&2; exit 1; }

[ -f deploy/.ship.local ] && . deploy/.ship.local
# 默认用仓库自带的 venv。从 git worktree 里发布时 .venv 不在这儿，
# 用 VT_PYTHON 指到主检出的那个。
: "${VT_PYTHON:=.venv/bin/python}"
[ -x "$VT_PYTHON" ] || { echo "找不到可执行的 python: ${VT_PYTHON}（从 worktree 发布时请设 VT_PYTHON 指向主检出的 .venv/bin/python）" >&2; exit 1; }
: "${VT_SSH_HOST:?请在 deploy/.ship.local 里设置 VT_SSH_HOST=用户名@服务器IP}"
: "${VT_SSH_KEY:=$HOME/.ssh/id_ed25519}"
SSH=(ssh -i "$VT_SSH_KEY" -o BatchMode=yes -o ConnectTimeout=25 -o ServerAliveInterval=5)

say() { printf '\n==> %s\n' "$1"; }
die() { printf '\n!! %s\n' "$1" >&2; exit 1; }

# 服务器上跑的永远是 main，所以默认推到 main，而不是「当前分支叫什么就推什么」——
# 从 worktree 或临时分支发布时后者会把代码推到一个服务器根本不看的分支上，
# 发布看起来成功，线上什么都没变。
: "${VT_REMOTE_BRANCH:=main}"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
git fetch -q origin "${VT_REMOTE_BRANCH}"
git merge-base --is-ancestor "origin/${VT_REMOTE_BRANCH}" HEAD \
  || die "本地 HEAD 不是 origin/${VT_REMOTE_BRANCH} 的后代，推上去需要 force。
    先 git fetch，把改动接到最新的 origin/${VT_REMOTE_BRANCH} 上再发布。"
say "[1/5] 构建前端（本地 ${BRANCH} → origin/${VT_REMOTE_BRANCH}）"
npx vite build >/dev/null || die "构建失败"
echo "    构建完成"

say "[2/5] 确认构建产物与源码同步"
if [ -n "$(git status --porcelain -- static/app)" ]; then
  git status --short -- static/app
  die "构建产物与已提交的版本不一致——说明改了 frontend/ 却没重新构建。
    先提交上面这些产物再发布：git add static/app && git commit -m '重新构建前端产物'"
fi
[ -z "$(git status --porcelain)" ] || { git status --short; die "工作区还有未提交的改动"; }
echo "    产物是最新的 ✓"

say "[3/5] 四套测试"
( cd frontend && npx tsc -p ../tsconfig.json --noEmit ) || die "typecheck 失败"
"$VT_PYTHON" -m pytest -q 2>&1 | tail -1
[ "${PIPESTATUS[0]}" = 0 ] || die "pytest 失败"
( cd frontend && node --test tests/*.test.ts 2>&1 | grep -E '^ℹ (pass|fail)' )
node --test extension/tests/*.test.js 2>&1 | grep -E '^ℹ (pass|fail)'

say "[4/5] 推送到 origin/${VT_REMOTE_BRANCH}"
git push origin "HEAD:${VT_REMOTE_BRANCH}"

say "[5/5] 服务器更新"
# 脱离会话执行：SSH 断线的 SIGHUP 会杀掉更新脚本，让服务器停在
# 「代码已换、进程还是旧的」的半吊子状态（2026-09-13 踩过）。
"${SSH[@]}" "$VT_SSH_HOST" \
  'cd ~/video-transcriber && rm -f /tmp/vt-update.log && setsid nohup bash deploy/update.sh > /tmp/vt-update.log 2>&1 < /dev/null & echo "    已在服务器后台启动"'

echo "    等待完成…"
WANT="$(git rev-parse HEAD)"
done_ok=0
for _ in $(seq 1 60); do
  tail="$("${SSH[@]}" "$VT_SSH_HOST" 'tail -4 /tmp/vt-update.log 2>/dev/null' || true)"
  case "$tail" in
    *更新完成*|*已是最新*) printf '%s\n' "$tail"; done_ok=1; break ;;
    *健康检查失败*|*已回滚*) printf '%s\n' "$tail"; die "服务器更新失败并已回滚，详见服务器 /tmp/vt-update.log" ;;
    *"!!"*)                  printf '%s\n' "$tail"; die "服务器更新脚本中止，详见服务器 /tmp/vt-update.log" ;;
  esac
done
[ "$done_ok" = 1 ] || die "等不到服务器更新结束。最后的日志：
$("${SSH[@]}" "$VT_SSH_HOST" 'tail -8 /tmp/vt-update.log 2>/dev/null' || echo '(读不到日志)')"

# 日志关键词只是启发式,不够当验收。真判据是服务器的 HEAD 等于刚推上去的提交——
# 否则「更新其实没发生、旧代码还在正常跑、健康检查照样通过」会被报成发布成功。
# 2026-09-13 就这么假成功过一次：服务器工作区有残留文件,update.sh 正确地拒绝了
# pull,而 ship.sh 在日志里没匹配到关键词就默默往下走了。
say "核对服务器代码版本"
GOT="$("${SSH[@]}" "$VT_SSH_HOST" 'cd ~/video-transcriber && git rev-parse HEAD')"
[ "$GOT" = "$WANT" ] || die "服务器 HEAD 是 ${GOT:0:8}，期望 ${WANT:0:8} —— 发布没有真正生效。
    去服务器看 /tmp/vt-update.log，常见原因是工作区有未提交的残留文件。"
echo "    服务器 HEAD = ${WANT:0:8} ✓"

say "健康检查"
"${SSH[@]}" "$VT_SSH_HOST" 'curl -fsS --max-time 10 http://127.0.0.1:8765/api/health' \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print("  ok =", d["ok"], "| version =", d["version"], "| worker =", d["worker"]["ok"])'
echo
echo "发布完成。"
