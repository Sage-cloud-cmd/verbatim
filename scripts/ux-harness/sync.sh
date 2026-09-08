#!/usr/bin/env bash
# 把 worktree 重新同步进隔离副本，并在副本里从仓库根构建前端。
#
# 用法: bash sync.sh
#
# 注意:
# - 排除 .git 和 node_modules —— node_modules 在副本里是指向 worktree 的符号链接，
#   rsync 若不排除会尝试同步链接目标的内容，白白复制 92M。
# - vite.config.ts 在仓库根，入口用绝对路径解析 frontend/*.html；在 frontend/ 目录下
#   执行 `npx vite build` 找不到根配置，必须在副本的仓库根目录执行。
set -euo pipefail
HARNESS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKTREE="/Users/adong/Documents/ToolsPackage/VideoTranscriber/.claude/worktrees/videotranscriber-frontend-rebuild-d61e14"
REPO="$HARNESS_DIR/repo"

mkdir -p "$REPO"
rsync -a --delete \
  --exclude .git \
  --exclude node_modules \
  --exclude frontend/node_modules \
  --exclude data \
  --exclude .venv \
  "$WORKTREE"/ "$REPO"/

# node_modules 不拷贝，用符号链接指回原 worktree 省空间。
ln -sfn "$WORKTREE/node_modules" "$REPO/node_modules"

echo "已同步 worktree -> $REPO"

cd "$REPO"
npx vite build
echo "vite build 完成，产物在 $REPO/static/app/"
