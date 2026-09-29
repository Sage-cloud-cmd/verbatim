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
# The site file is installed once: certbot adds the TLS block to it afterwards.
if [[ ! -f "/etc/nginx/sites-available/${SITE}" ]]; then
  install -m 0644 "${DEPLOY}/nginx.conf" "/etc/nginx/sites-available/${SITE}"
  ln -sfn "/etc/nginx/sites-available/${SITE}" "/etc/nginx/sites-enabled/${SITE}"
fi

# --- this release ------------------------------------------------------------------
cd "${RELEASE}"
/usr/local/bin/bun install --frozen-lockfile --production --silent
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
