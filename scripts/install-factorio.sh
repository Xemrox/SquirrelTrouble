#!/usr/bin/env bash
# Downloads the headless Linux server, verifies it, and unpacks it: `install-factorio.sh <target dir>`.
# The binary is then <target dir>/factorio/bin/x64/factorio.
set -euo pipefail

target="${1:?Usage: install-factorio.sh <target dir>}"
source "$(dirname "${BASH_SOURCE[0]}")/../tools/factorio-version.sh"

curl -sSfL --retry 3 -o "$target/factorio.tar.xz" \
  "https://factorio.com/get-download/$FACTORIO_VERSION/headless/linux64"
echo "$FACTORIO_SHA256  $target/factorio.tar.xz" | sha256sum --check
tar -xJf "$target/factorio.tar.xz" -C "$target"
