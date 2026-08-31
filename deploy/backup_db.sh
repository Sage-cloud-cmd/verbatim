#!/usr/bin/env bash
# 数据库热备份 —— 用 SQLite 官方在线备份 API，不停服、WAL 安全。
#
#   bash deploy/backup_db.sh          # 备份一次，并轮转旧备份
#   BACKUP_KEEP=30 bash deploy/backup_db.sh
#
# 由 deploy/video-transcriber-backup.timer 每天自动调用，
# 也在 deploy/update.sh 更新代码前被调用一次。
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"

# 与 videotranscriber/infrastructure/storage.py 同一套解析规则：环境变量优先，否则项目内 data/
if [ -f "$PROJECT_DIR/.env" ]; then
  # 只取这一个变量，避免把整个 .env（含 API key）灌进当前 shell
  ENV_DATA_DIR="$(grep -E '^VIDEO_TRANSCRIBER_DATA_DIR=' "$PROJECT_DIR/.env" | tail -1 | cut -d= -f2- | tr -d '"'"'"' ' || true)"
fi
DATA_DIR="${VIDEO_TRANSCRIBER_DATA_DIR:-${ENV_DATA_DIR:-$PROJECT_DIR/data}}"
[ -n "$DATA_DIR" ] || DATA_DIR="$PROJECT_DIR/data"

DB="$DATA_DIR/app.db"
BACKUP_DIR="$DATA_DIR/backups"
KEEP="${BACKUP_KEEP:-14}"

PYTHON="$PROJECT_DIR/.venv/bin/python"
[ -x "$PYTHON" ] || PYTHON="$(command -v python3)"
[ -n "$PYTHON" ] || { echo "找不到 python3" >&2; exit 1; }

[ -f "$DB" ] || { echo "找不到数据库: $DB" >&2; exit 1; }
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

STAMP="$(date +%Y%m%d-%H%M%S)"
TARGET="$BACKUP_DIR/app-$STAMP.db"

# 备份 + 完整性校验一次做完。校验不过就地删除，绝不留下一个看着像备份的坏文件。
"$PYTHON" - "$DB" "$TARGET" <<'PY'
import sqlite3
import sys

src_path, dst_path = sys.argv[1], sys.argv[2]
src = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True)
dst = sqlite3.connect(dst_path)
try:
    with dst:
        src.backup(dst)  # 在线备份：不阻塞正在运行的服务
    verdict = dst.execute("PRAGMA integrity_check").fetchone()[0]
    tasks = dst.execute("SELECT count(*) FROM tasks").fetchone()[0]
    users = dst.execute("SELECT count(*) FROM users").fetchone()[0]
    # 备份是冷存档，不需要 WAL。切成 DELETE 模式，避免残留 -wal/-shm 伴生文件
    # 导致 gzip 只压到主库、恢复时旁边还躺着两个孤儿文件。
    dst.execute("PRAGMA journal_mode=DELETE")
finally:
    dst.close()
    src.close()

if verdict != "ok":
    sys.exit(f"备份完整性校验失败: {verdict}")
print(f"校验通过：{users} 个账号 / {tasks} 个任务")
PY

chmod 600 "$TARGET"
rm -f "$TARGET-shm" "$TARGET-wal"   # 兜底：任何情况下都不把伴生文件留在备份目录
gzip -f "$TARGET"
echo "已备份 → ${TARGET}.gz ($(du -h "${TARGET}.gz" | cut -f1))"

# 轮转：按修改时间保留最近 KEEP 份
cd "$BACKUP_DIR"
REMOVED="$(ls -1t app-*.db.gz 2>/dev/null | tail -n +"$((KEEP + 1))" || true)"
if [ -n "$REMOVED" ]; then
  echo "$REMOVED" | xargs rm -f
  echo "已清理 $(echo "$REMOVED" | wc -l | tr -d ' ') 份过期备份（保留最近 $KEEP 份）"
fi
