#!/usr/bin/env bash
# Keeps pages that were opened before a release working after it: copies the web build files of
# the release that was live into the new release, beside its own.
#
# A page loads most of its code only when it is needed, by file names that change with every
# build, and nginx serves /assets/ from the current release alone: a tab opened before a release
# got a 404 for every part it had not loaded yet. The names carry a hash of the content, so old
# files never collide with new ones; a name both builds have is left as the new build has it.
#
# Only the previous release's own files are carried, not the ones it had carried itself (it lists
# those in its carried-assets.txt): one release back stays loadable, and releases do not grow
# with every release before them.
#
#   carry-assets.sh <previous release directory> <new release directory>
set -euo pipefail

previous=${1:?previous release directory}
release=${2:?new release directory}
from="${previous}/apps/web/dist/assets"
to="${release}/apps/web/dist/assets"
# A release without a web build has nowhere to carry them to.
[[ -d "${to}" ]] || exit 0

# On a first install there is no previous build and the pattern matches nothing. Running again
# for the same pair finds every file in place and changes nothing.
for file in "${from}"/*; do
  [[ -f "${file}" ]] || continue
  name=${file##*/}
  if [[ -f "${previous}/carried-assets.txt" ]] &&
    grep -qxF -- "${name}" "${previous}/carried-assets.txt"; then
    continue
  fi
  [[ -e "${to}/${name}" ]] && continue
  # Listed before it is copied: a run cut off in between leaves a name without a file, never a
  # carried file that passes for the release's own.
  printf '%s\n' "${name}" >>"${release}/carried-assets.txt"
  cp -p "${file}" "${to}/${name}"
done
