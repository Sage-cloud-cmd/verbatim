#!/usr/bin/env bash
# 打不开自己的网站时跑这个：bash deploy/unban.sh
#
# 症状对照：
#   · 浏览器转很久然后 ERR_TIMED_OUT / ERR_CONNECTION_REFUSED
#   · 但服务其实是好的（本脚本会顺带确认）
#   → 你的出口 IP 被 fail2ban 封了。
#
# 走的是 SSH，而 VT 的两个 jail 只封 80/443，所以**被封的时候这条路仍然通**。
# 不带参数 = 只看现状；带 IP 或 --me = 解封。
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
[ -f deploy/.ship.local ] && . deploy/.ship.local
: "${VT_SSH_HOST:?请在 deploy/.ship.local 里设置 VT_SSH_HOST=用户名@服务器IP}"
: "${VT_SSH_KEY:=$HOME/.ssh/id_ed25519}"
SSH=(ssh -i "$VT_SSH_KEY" -o BatchMode=yes -o ConnectTimeout=25)

target="${1:-}"
if [ "$target" = "--me" ] || [ -z "$target" ]; then
  mine="$(curl -fsS --max-time 8 https://api.ipify.org 2>/dev/null || true)"
  [ -n "$mine" ] && printf '你当前的出口 IP：%s\n\n' "$mine"
  [ "$target" = "--me" ] && target="$mine"
fi

printf '==> 服务本身还活着吗\n'
"${SSH[@]}" "$VT_SSH_HOST" \
  'curl -fsS --max-time 8 -o /dev/null -w "    本机健康检查 HTTP %{http_code}\n" http://127.0.0.1:8765/api/health' \
  || printf '    !! 本机健康检查失败 —— 这次不是封禁问题，去看 journalctl -u video-transcriber\n'

printf '\n==> 当前封禁\n'
"${SSH[@]}" "$VT_SSH_HOST" '
for j in vt-auth vt-abuse; do
  printf "    [%s] " "$j"
  sudo fail2ban-client status "$j" 2>/dev/null \
    | sed -n "s/.*Banned IP list:[[:space:]]*//p" \
    | sed "s/^$/（空）/"
done'

if [ -z "$target" ]; then
  printf '\n只看不动。要解封：bash deploy/unban.sh --me   或   bash deploy/unban.sh <IP>\n'
  exit 0
fi

printf '\n==> 解封 %s\n' "$target"
"${SSH[@]}" "$VT_SSH_HOST" "
for j in vt-auth vt-abuse; do
  if sudo fail2ban-client set \$j unbanip '$target' >/dev/null 2>&1; then
    echo \"    \$j：已解封\"
  else
    echo \"    \$j：本来就没封\"
  fi
done"

printf '\n==> 复查\n'
if curl -fsS --max-time 15 -o /dev/null -w "    https 访问 HTTP %{http_code}\n" https://vt.0798520.xyz/api/health; then
  printf '\n好了，可以打开网站了。\n'
else
  printf '\n    还是连不上。可能不是这两个 jail —— 到服务器上跑：\n'
  printf '      sudo fail2ban-client banned\n'
  printf '      sudo nft list table inet vt-f2b\n'
fi
