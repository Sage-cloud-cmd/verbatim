#!/usr/bin/env bash
# Release from the Mac: check → build the web app → upload HEAD + web build → install on the server
# → ask the live site for every route → wait for the restarted worker's start-up self-test and
# warn when it did not pass (transcription would then fail for everyone).
# Usage: bash deploy/ship.sh     (VERBATIM_SSH overrides the target, default the ssh alias
#                                 `verbatim` from ~/.ssh/config, which keeps the server address
#                                 out of the repo; VERBATIM_SITE the site asked afterwards)
set -euo pipefail

HOST="${VERBATIM_SSH:-verbatim}"
cd "$(git rev-parse --show-toplevel)"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "工作区有未提交的改动，先提交再发布。" >&2
  exit 1
fi
SHA=$(git rev-parse --short HEAD)

bun install --frozen-lockfile
bun run check
(cd apps/web && bunx vite build --logLevel warn)
# The site serves the extension download itself: apps/web/dist/downloads/.
bun deploy/pack-extension.ts

work=$(mktemp -d)
trap 'rm -rf "${work}"' EXIT
git archive --format=tar --prefix="${SHA}/" HEAD >"${work}/release.tar"
# The server has no web toolchain: ship the built pages with the source.
tar -rf "${work}/release.tar" -s "|^|${SHA}/|" apps/web/dist
gzip -9 "${work}/release.tar"

# A self-test older than this belongs to the worker before this release.
since_ms=$(($(date +%s) * 1000))
scp -q "${work}/release.tar.gz" "${HOST}:/tmp/verbatim-${SHA}.tar.gz"
# Unpacking into a new release directory and switching a symlink keeps a dropped SSH session
# from leaving the running version half-replaced.
ssh "${HOST}" "sudo tar -xzf /tmp/verbatim-${SHA}.tar.gz -C /tmp && \
  sudo rm -rf /opt/verbatim/releases/${SHA} && sudo mkdir -p /opt/verbatim/releases && \
  sudo mv /tmp/${SHA} /opt/verbatim/releases/${SHA} && rm -f /tmp/verbatim-${SHA}.tar.gz && \
  sudo bash /opt/verbatim/releases/${SHA}/deploy/remote.sh"
echo "已发布 ${SHA}"
# The one check that sees the proxy in front of the API: every route must still reach it. Then the
# worker's own check of transcoding, silence detection and chunking, on a clip that ships with
# the code (no provider asked): a warning when it did not pass.
bun deploy/check-routes.ts "${VERBATIM_SITE:-https://verbatim.0798520.xyz}" \
  --self-test-since="${since_ms}"
