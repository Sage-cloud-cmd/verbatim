#!/usr/bin/env bash
# One-off for the server installed before 2026-10-10. remote.sh installs the nginx site file only
# once, so the fix in nginx.conf never reaches that server: this adds the same block there, the
# exact-match location for step 1 of a local upload, which nginx was answering with a 301. It
# checks the answer afterwards and puts the file back if anything is off. Safe to run twice.
#
#   ssh ubuntu@138.2.111.114 'sudo bash -s' < deploy/fix-upload-redirect.sh
#
# `print <file>` only writes the fixed text of <file> to stdout and changes nothing.
set -euo pipefail

SITE=verbatim.0798520.xyz
FILE="/etc/nginx/sites-available/${SITE}"
ANCHOR='    # Local uploads: streamed straight through, up to the 4 GiB upload limit.'
BLOCK='    # Step 1 of a local upload is a JSON POST to exactly this path, and needs this block: for a
    # proxied location whose name ends in a slash, like the next one, nginx answers the name
    # without the slash with a 301 to the name with it, which a browser follows as a GET.
    location = /api/uploads {
        proxy_pass http://127.0.0.1:5320;
        include /etc/nginx/snippets/verbatim-proxy.conf;
    }
'

fixed() {
  ANCHOR="${ANCHOR}" BLOCK="${BLOCK}" \
    awk '$0 == ENVIRON["ANCHOR"] { print ENVIRON["BLOCK"] } { print }' "$1"
}

if [[ "${1:-}" == print ]]; then
  fixed "$2"
  exit 0
fi

# What the live site answers to step 1 without a login, asked on the server itself.
answer() {
  curl -sk -o /dev/null -w '%{http_code}' -m 10 -X POST -H 'Content-Type: application/json' \
    -d '{}' --resolve "${SITE}:443:127.0.0.1" "https://${SITE}/api/uploads" || true
}

# nginx hands new requests to the reloaded workers within moments, not at once.
reaches_api() {
  for _ in $(seq 1 20); do
    [[ "$(answer)" == 401 ]] && return 0
    sleep 0.5
  done
  return 1
}

if grep -q 'location = /api/uploads ' "${FILE}"; then
  echo "这台服务器已经修过了（POST /api/uploads 现在回答 HTTP $(answer)），没有改动。"
  exit 0
fi
if ! grep -qxF "${ANCHOR}" "${FILE}"; then
  echo "nginx 配置和预期的不一样，没有改动。" >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "${work}"' EXIT
cp -p "${FILE}" "${work}/before"
fixed "${work}/before" >"${work}/after"
cat "${work}/after" >"${FILE}"
if nginx -t -q && systemctl reload nginx && reaches_api; then
  echo "修好了：POST /api/uploads 现在由后台回答（未登录是 401），不再被 nginx 跳转。"
else
  cat "${work}/before" >"${FILE}"
  nginx -t -q && systemctl reload nginx
  echo "没有修好，nginx 配置已恢复原样。" >&2
  exit 1
fi
