#!/usr/bin/env bash
# Prints the files in squirrel_madness/scripts/ that changed since a commit, as a JSON list.
# A changed test file counts as a change of the script that it tests.
# Without a commit, or with one that no longer exists, it uses the last 24 hours.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
base="${1:-}"
if ! git cat-file -e "$base^{commit}" 2>/dev/null; then
  base="$(git rev-list -1 --first-parent --before='24 hours ago' HEAD)"
fi

git diff --name-only "$base" HEAD -- squirrel_madness/scripts squirrel_madness/tests |
  sed -nE 's|^squirrel_madness/tests/(.*)_test\.lua$|squirrel_madness/scripts/\1.lua|p; /^squirrel_madness\/scripts\/.*\.lua$/p' |
  sort -u |
  while IFS= read -r file; do
    # Leaves out deleted files, and tests that belong to no single script. Also leaves out the constants:
    # the tests calculate with them, so they pass with other values too. mutation-baseline.js leaves out the same files.
    case "$file" in squirrel_madness/scripts/tests.lua | squirrel_madness/scripts/constants.lua) continue ;; esac
    if [[ -f "$file" ]]; then echo "$file"; fi
  done |
  jq -Rcn '[inputs]'
