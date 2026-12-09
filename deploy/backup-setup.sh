#!/usr/bin/env bash
# Run by the owner in their own terminal: turns on the off-site backup. Asks for the bucket, the
# endpoint, the RAM sub-account's AccessKey and the age public key, writes /etc/verbatim/backup.env
# on the server through ssh's stdin (never as command arguments, which show in `ps`), runs the
# backup once and prints the result. Prepare the bucket and keys first: deploy/RESTORE.md.
# Usage: bash deploy/backup-setup.sh     (VERBATIM_SSH overrides the target, default the ssh alias
#                                         `verbatim` from ~/.ssh/config)
set -euo pipefail

HOST="${VERBATIM_SSH:-verbatim}"
ENV_FILE=/etc/verbatim/backup.env
STATUS_FILE=/var/lib/verbatim/backups/status.json
UNIT=verbatim-backup.service

BUCKET_RE='^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'
REGION_RE='^[a-z0-9-]+$'
ENDPOINT_RE='^https://[A-Za-z0-9.-]+(:[0-9]+)?$'
KEY_RE='^[A-Za-z0-9+/=_.-]+$'
RECIPIENT_RE='^age1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58,}$'

# ask VAR "提示" [默认值] [正则] — asks again until the answer matches.
ask() {
  local answer=""
  while true; do
    if [[ -n "${3:-}" ]]; then printf '%s [%s]：' "${2}" "${3}"; else printf '%s：' "${2}"; fi
    IFS= read -r answer || exit 1
    answer="${answer:-${3:-}}"
    if [[ -n "${answer}" && ( -z "${4:-}" || "${answer}" =~ ${4:-} ) ]]; then break; fi
    printf '  格式不对，请重新输入。\n'
  done
  printf -v "${1}" '%s' "${answer}"
}

# ask_secret VAR "提示" — like ask, but nothing is shown while typing.
ask_secret() {
  local answer=""
  while true; do
    printf '%s（输入时不显示）：' "${2}"
    IFS= read -rs answer || exit 1
    printf '\n'
    if [[ -n "${answer}" && "${answer}" =~ ${KEY_RE} ]]; then break; fi
    printf '  不能为空，也不能有空格或引号，请重新输入。\n'
  done
  printf -v "${1}" '%s' "${answer}"
}

confirm() {
  local reply=""
  printf '%s [y/N] ' "${1}"
  IFS= read -r reply || true
  [[ "${reply}" =~ ^[Yy] ]]
}

cat <<EOF
设置 Verbatim 异地备份（服务器：${HOST}）

开始前请准备好（做法见 deploy/RESTORE.md）：
  1. 阿里云 OSS 新加坡地域的私有存储桶（开版本控制、180 天生命周期）
  2. 只能上传和读取、不能删除的 RAM 子账号的 AccessKey ID 和 Secret
  3. 用 bun deploy/backup-key.ts 生成的 age 公钥（age1 开头）

EOF

if ! ssh "${HOST}" "grep -q backup.env /etc/systemd/system/${UNIT}" </dev/null; then
  echo "服务器上的备份任务还是旧版本：先发布新版本（bash deploy/ship.sh），再运行这个脚本。" >&2
  exit 1
fi
if ssh "${HOST}" "sudo test -f ${ENV_FILE}" </dev/null; then
  confirm "服务器上已经有异地备份设置，要覆盖吗？" || exit 0
fi

ask BUCKET "存储桶名字" "" "${BUCKET_RE}"
ask REGION "地域" "ap-southeast-1" "${REGION_RE}"
ask ENDPOINT "S3 兼容地址（不带存储桶名）" "https://s3.oss-${REGION}.aliyuncs.com" "${ENDPOINT_RE}"
ask_secret KEY_ID "RAM 子账号的 AccessKey ID"
ask_secret KEY_SECRET "RAM 子账号的 AccessKey Secret"
ask RECIPIENT "age 公钥" "" "${RECIPIENT_RE}"

cat <<EOF

将写入 ${HOST}:${ENV_FILE}（只有 root 能读，只有备份任务会加载）：
  存储桶      ${BUCKET}
  地域        ${REGION}
  地址        ${ENDPOINT}
  AccessKey   ${KEY_ID:0:4}****（Secret 已输入，不显示）
  age 公钥    ${RECIPIENT}

EOF
confirm "确认写入并立即运行一次备份？" || exit 0

# printf is a shell builtin: the secret goes into the pipe, not into any command line.
printf '%s\n' \
  "# Off-site backup, written by deploy/backup-setup.sh; loaded only by ${UNIT}." \
  "VERBATIM_BACKUP_AGE_RECIPIENT=${RECIPIENT}" \
  "VERBATIM_BACKUP_S3_ENDPOINT=${ENDPOINT}" \
  "VERBATIM_BACKUP_S3_REGION=${REGION}" \
  "VERBATIM_BACKUP_S3_BUCKET=${BUCKET}" \
  "VERBATIM_BACKUP_S3_ACCESS_KEY_ID=${KEY_ID}" \
  "VERBATIM_BACKUP_S3_SECRET_ACCESS_KEY=${KEY_SECRET}" |
  ssh "${HOST}" "sudo install -m 0600 -o root -g root /dev/stdin ${ENV_FILE}"
unset KEY_ID KEY_SECRET
echo "已写入 ${ENV_FILE}。"
echo "正在运行第一次备份（快照、打包、加密、上传，可能要几分钟）…"

ran=0
ssh "${HOST}" "sudo systemctl start ${UNIT}" </dev/null && ran=1
status=$(ssh "${HOST}" "sudo cat ${STATUS_FILE}" </dev/null 2>/dev/null || true)

# Prints the result in Chinese; exits 0 only when the off-site copy went up.
report='
let s;
try { s = JSON.parse(await Bun.stdin.text()); } catch { console.log("没读到备份状态文件。"); process.exit(1); }
const o = s.offsite ?? {};
const when = (iso) => (iso ? new Date(iso).toLocaleString("zh-CN", { hour12: false }) : "—");
if (s.local) console.log(`本机备份：${s.local.file}（${when(s.local.at)}）`);
if (!o.configured) console.log("异地备份：没有生效，服务器没读到设置。");
else if (o.lastError) console.log(`异地备份失败：${o.lastError}`);
else console.log(`异地备份成功：${o.object}，${(o.bytes / 1048576).toFixed(1)} MB（${when(o.lastSuccessAt)}）`);
process.exit(o.configured && !o.lastError ? 0 : 1);
'
if printf '%s' "${status}" | bun -e "${report}" && [[ "${ran}" == 1 ]]; then
  cat <<EOF

完成。以后每天 04:00 UTC（北京时间 12:00）自动备份，管理页「存储与备份」可以看到状态。
下一步：在 OSS 控制台下载刚上传的那份，按 deploy/RESTORE.md 做一次恢复演练。
EOF
else
  cat <<EOF >&2

备份没有成功。看日志：ssh ${HOST} 'sudo journalctl -u ${UNIT} -n 50 --no-pager'
改好设置后可以再运行一次这个脚本。
EOF
  exit 1
fi
