#!/usr/bin/env bash
# Runs on the server as root from inside an extracted release: /opt/verbatim/releases/<sha>.
# Idempotent: first run sets the machine up, later runs only install deps, switch and restart.
set -euo pipefail

BUN_VERSION=1.4.2
RELEASE=$(cd "$(dirname "$0")/.." && pwd)
DEPLOY="${RELEASE}/deploy"
SITE=verbatim.0798520.xyz

# --- one-time setup ----------------------------------------------------------------
id verbatim >/dev/null 2>&1 ||
  useradd --system --home-dir /var/lib/verbatim --shell /usr/sbin/nologin verbatim
install -d -o verbatim -g verbatim -m 0750 /var/lib/verbatim
install -d -m 0755 /opt/verbatim /opt/verbatim/releases
install -d -o root -g verbatim -m 0750 /etc/verbatim

if [[ "$(/usr/local/bin/bun --version 2>/dev/null || true)" != "${BUN_VERSION}" ]]; then
  command -v unzip >/dev/null || apt-get install -y -qq unzip
  work=$(mktemp -d)
  base="https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}"
  curl -fsSL -o "${work}/bun-linux-aarch64.zip" "${base}/bun-linux-aarch64.zip"
  curl -fsSL -o "${work}/SHASUMS256.txt" "${base}/SHASUMS256.txt"
  (cd "${work}" && grep " bun-linux-aarch64.zip$" SHASUMS256.txt | sha256sum -c --quiet -)
  unzip -q -o "${work}/bun-linux-aarch64.zip" -d "${work}"
  install -m 0755 "${work}/bun-linux-aarch64/bun" /usr/local/bin/bun
  rm -rf "${work}"
fi

[[ -f /etc/verbatim/verbatim.env ]] ||
  install -o root -g verbatim -m 0640 "${DEPLOY}/verbatim.env.example" /etc/verbatim/verbatim.env

for unit in verbatim-api.service verbatim-worker.service verbatim-backup.service verbatim-backup.timer; do
  install -m 0644 "${DEPLOY}/${unit}" "/etc/systemd/system/${unit}"
done
systemctl daemon-reload
systemctl enable --quiet verbatim-api verbatim-worker
systemctl enable --quiet --now verbatim-backup.timer

install -m 0644 "${DEPLOY}/nginx-proxy.conf" /etc/nginx/snippets/verbatim-proxy.conf
install -m 0644 "${DEPLOY}/nginx-server.conf" /etc/nginx/snippets/verbatim-server.conf
# The site file is installed once: certbot adds the TLS block to it afterwards.
site="/etc/nginx/sites-available/${SITE}"
if [[ ! -f "${site}" ]]; then
  install -m 0644 "${DEPLOY}/nginx.conf" "${site}"
  ln -sfn "${site}" "/etc/nginx/sites-enabled/${SITE}"
fi
# A site file installed before the server snippet existed gets its include line, once: right after
# the `root` line of this site's own server block, nothing else touched. If nginx then refuses the
# configuration, the file goes back exactly as it was and the release carries on without it.
if ! grep -q 'snippets/verbatim-server.conf' "${site}"; then
  patched=$(mktemp)
  if awk '
    { print }
    !done && /^[ \t]*root \/opt\/verbatim\/current\/apps\/web\/dist;[ \t]*$/ {
      match($0, /^[ \t]*/)
      printf "%sinclude /etc/nginx/snippets/verbatim-server.conf;\n", substr($0, 1, RLENGTH)
      done = 1
    }
  ' "${site}" >"${patched}" && grep -q 'snippets/verbatim-server.conf' "${patched}"; then
    cp -p "${site}" "${site}.before-server-snippet"
    cat "${patched}" >"${site}"
    if nginx -t -q; then
      rm -f "${site}.before-server-snippet"
    else
      mv -f "${site}.before-server-snippet" "${site}"
      echo "nginx 没有接受加了压缩和长连接配置的站点文件，已恢复原样；这次发布照常。" >&2
    fi
  else
    echo "站点文件里没找到这个站点的 root 那一行，没有加压缩和长连接配置；这次发布照常。" >&2
  fi
  rm -f "${patched}"
fi

# --- this release ------------------------------------------------------------------
cd "${RELEASE}"
/usr/local/bin/bun install --frozen-lockfile --production --silent
# Pages opened before this release keep finding the code they have not loaded yet.
previous=""
if [[ -e /opt/verbatim/current ]]; then
  previous=$(readlink -f /opt/verbatim/current)
  bash "${DEPLOY}/carry-assets.sh" "${previous}" "${RELEASE}"
fi
chmod -R a+rX "${RELEASE}"

ln -sfn "${RELEASE}" /opt/verbatim/current.next
mv -T /opt/verbatim/current.next /opt/verbatim/current
nginx -t -q && systemctl reload nginx
systemctl restart verbatim-api verbatim-worker

# Keep the five newest releases, never the one now running.
current=$(readlink -f /opt/verbatim/current)
ls -1dt /opt/verbatim/releases/*/ | tail -n +6 | while read -r old; do
  [[ "$(readlink -f "${old}")" == "${current}" ]] || rm -rf "${old}"
done

for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:5320/api/health >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS http://127.0.0.1:5320/api/health
echo

# DeepTutor reads Verbatim's tools once, when it connects, and keeps what it read for as long as
# it runs: their descriptions and what they take. A release that changes the tool list is
# invisible to it until it connects again (and before 2026-10-11, when tools still listed the
# exact shape of their answers, a changed answer made every call fail in it). So when the list
# this release publishes differs from the one before, DeepTutor is restarted: about 20 seconds of
# it being away, instead of friends talking to a model that was told about tools as they used to
# be. VERBATIM_KEEP_DEEPTUTOR=1 skips it.
listing=packages/contract/src/mcp.ts
if [[ -n "${previous}" && "${previous}" != "${RELEASE}" && -f "${previous}/${listing}" ]] &&
  ! cmp -s "${previous}/${listing}" "${RELEASE}/${listing}"; then
  if [[ "${VERBATIM_KEEP_DEEPTUTOR:-}" == 1 ]]; then
    echo "MCP 工具说明有变化；按 VERBATIM_KEEP_DEEPTUTOR=1 没有重启 DeepTutor，它重连之前用的还是旧说明。"
  elif command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -qx deeptutor; then
    if docker restart deeptutor >/dev/null; then
      echo "MCP 工具说明有变化：已重启 DeepTutor，让它重新读取 Verbatim 的工具。"
    else
      echo "MCP 工具说明有变化，但 DeepTutor 没能重启；请手动执行 sudo docker restart deeptutor。" >&2
    fi
  fi
fi
