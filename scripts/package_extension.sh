#!/usr/bin/env bash
# 把 extension/ 的内容（而不是外层文件夹）打成 Chrome 可加载的 ZIP。
# 用法：bash scripts/package_extension.sh [输出 ZIP 路径]
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
SOURCE_DIR="${PROJECT_DIR}/extension"
VERSION="$(python3 - "${SOURCE_DIR}/manifest.json" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    print(json.load(handle)["version"])
PY
)"
OUTPUT_PATH="${1:-${PROJECT_DIR}/dist/video-transcriber-extension-${VERSION}.zip}"
OUTPUT_DIR="$(dirname "${OUTPUT_PATH}")"

if ! command -v zip >/dev/null 2>&1; then
    echo "未找到 zip 命令。macOS 可先安装 Command Line Tools：xcode-select --install" >&2
    exit 1
fi
if [ -e "${OUTPUT_PATH}" ]; then
    echo "输出文件已存在，为避免覆盖已停止：${OUTPUT_PATH}" >&2
    exit 1
fi

mkdir -p "${OUTPUT_DIR}"
(
    cd "${SOURCE_DIR}"
    zip -qr "${OUTPUT_PATH}" . -x 'tests/*' -x '*.DS_Store'
)

echo "已生成：${OUTPUT_PATH}"
echo "解压后请选择其中直接包含 manifest.json 的文件夹加载扩展。"
