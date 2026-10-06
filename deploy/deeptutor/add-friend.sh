#!/usr/bin/env bash
# Runs on the server. Gives one friend everything in one go:
#   1. a Verbatim account (skipped when the email already has one),
#   2. their own Verbatim MCP token (never shown: it goes straight into DeepTutor),
#   3. a DeepTutor account lent the admin's assignable models,
#   4. that DeepTutor account's own 「MCP 服务 → Verbatim」 pointing at their library.
# It ends with a message to send the friend. Running it again for the same email is safe: the
# Verbatim account is left alone, the DeepTutor password and the token are replaced.
#
# Usage:  sudo bash /opt/verbatim/current/deploy/deeptutor/add-friend.sh
set -euo pipefail

VERBATIM=/opt/verbatim/current
ENV_FILE=/etc/verbatim/verbatim.env
CONTAINER=deeptutor
DEEPTUTOR_URL="${DEEPTUTOR_URL:-https://deeptutor.0798520.xyz}"
HERE=$(cd "$(dirname "$0")" && pwd)

[[ ${EUID} -eq 0 ]] || { echo "请用 sudo 运行。" >&2; exit 1; }
[[ -f "${HERE}/add_friend.py" ]] || { echo "找不到 ${HERE}/add_friend.py" >&2; exit 1; }
docker inspect "${CONTAINER}" >/dev/null 2>&1 || { echo "没有找到 DeepTutor 容器。" >&2; exit 1; }

VERBATIM_ORIGIN=$(sed -n 's/^VERBATIM_PUBLIC_ORIGIN=//p' "${ENV_FILE}" | tr -d "\"' ")
[[ -n "${VERBATIM_ORIGIN}" ]] || { echo "${ENV_FILE} 里没有 VERBATIM_PUBLIC_ORIGIN。" >&2; exit 1; }

# The API's own environment and user, so the command opens the same database the same way.
verbatim_cli() {
  systemd-run --quiet --pipe --wait --collect --uid=verbatim --gid=verbatim \
    -p EnvironmentFile="${ENV_FILE}" -p WorkingDirectory="${VERBATIM}" \
    -E HOME=/var/lib/verbatim -E BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 \
    /usr/local/bin/bun apps/api/src/cli.ts "$@"
}

echo "给一位朋友开通 Verbatim 和 DeepTutor。"
read -r -p "朋友的邮箱（两边都用它登录）：" EMAIL
EMAIL=$(printf '%s' "${EMAIL}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')
[[ "${EMAIL}" =~ ^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "邮箱格式不对。" >&2; exit 1; }
read -r -p "朋友的名字（显示用）：" NAME
NAME=${NAME:-${EMAIL%%@*}}
read -r -p "你的 DeepTutor 管理员用户名：" ADMIN_USER
read -r -s -p "你的 DeepTutor 管理员密码（不会显示，也不会保存）：" ADMIN_PASSWORD
echo

# Easy to read aloud: no 0/O, 1/l/I.
PASSWORD=$(set +o pipefail; LC_ALL=C tr -dc 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789' </dev/urandom | head -c 14)

echo "1/3 Verbatim 账号…"
ACCOUNT=$(printf '%s\n' "${PASSWORD}" | verbatim_cli add-member --email "${EMAIL}" --name "${NAME}")
[[ "${ACCOUNT}" == created || "${ACCOUNT}" == exists ]] || { echo "创建 Verbatim 账号失败。" >&2; exit 1; }

echo "2/3 Verbatim 令牌…"
TOKEN=$(verbatim_cli mcp-token --email "${EMAIL}" --name DeepTutor)
[[ "${TOKEN}" == vb_mcp_* ]] || { echo "生成令牌失败。" >&2; exit 1; }

echo "3/3 DeepTutor 账号、模型和 MCP…"
# Secrets travel in the environment of a short-lived process and down a pipe: never in argv.
JOB=$(ADMIN_USER="${ADMIN_USER}" ADMIN_PASSWORD="${ADMIN_PASSWORD}" FRIEND="${EMAIL}" \
  FRIEND_PASSWORD="${PASSWORD}" MCP_URL="${VERBATIM_ORIGIN}/mcp" MCP_TOKEN="${TOKEN}" python3 -c '
import json, os
e = os.environ
print(json.dumps({"admin_user": e["ADMIN_USER"], "admin_password": e["ADMIN_PASSWORD"],
                  "friend_user": e["FRIEND"], "friend_password": e["FRIEND_PASSWORD"],
                  "mcp_url": e["MCP_URL"], "mcp_token": e["MCP_TOKEN"]}))')
unset ADMIN_PASSWORD TOKEN
if ! RESULT=$(printf '%s' "${JOB}" | docker exec -i "${CONTAINER}" python -c "$(cat "${HERE}/add_friend.py")"); then
  unset JOB
  echo "没有配成：$(printf '%s' "${RESULT}" | python3 -c 'import json,sys; print(json.loads(sys.stdin.read().splitlines()[-1]).get("reason", "未知原因"))' 2>/dev/null || echo "DeepTutor 没有回应")" >&2
  [[ "${ACCOUNT}" == created ]] && echo "Verbatim 账号已经建好（${EMAIL}），修好上面的问题后重跑这个脚本即可。" >&2
  exit 1
fi
unset JOB
TOOLS=$(printf '%s' "${RESULT}" | python3 -c 'import json,sys; print(json.loads(sys.stdin.read().splitlines()[-1])["tools"])')
echo "配好了：DeepTutor 已连上这位朋友的 Verbatim（${TOOLS} 个工具）。"
echo
echo "──────── 复制下面这段发给对方 ────────"
echo "我给你开了 DeepTutor 账号，学习、提问都在这里，也能把视频变成文字再讲给你听。"
echo "网址：${DEEPTUTOR_URL}"
echo "账号：${EMAIL}"
echo "密码：${PASSWORD}"
if [[ "${ACCOUNT}" == created ]]; then
  echo "先做一件事：用同一个账号和密码登录 ${VERBATIM_ORIGIN} ，在「设置」里填上你自己的语音识别 Key（转录要用）。"
else
  echo "你的 Verbatim 账号（${VERBATIM_ORIGIN}）没有变，密码还是原来的。"
fi
echo "之后在 DeepTutor 里把 B 站、抖音或公开视频链接发给它，说「帮我转录」就行。"
echo "小鹅通、YouTube 或手机里的录屏：跟它说要转录，它会给你一个上传链接，点开选文件。"
echo "──────────────────────────────────────"
echo "DeepTutor 的密码对方自己改不了，要改时重跑这个脚本。"
