#!/usr/bin/env bash
# Adds one line of metrics to the history on the `metrics` branch and builds the dashboard:
# `publish-metrics.sh <metrics file> <site folder> [prefix]`. With a prefix, it uses other files on this branch, for
# example `mutation-history.jsonl`, so that measurements at different times do not overwrite each other. Only GitHub Actions runs it, because it pushes.
set -euo pipefail

metrics="$1"
site="$2"
history="${3:+$3-}history.jsonl"
latest="${3:+$3-}latest.json"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
branch="$(mktemp -d)"

cd "$root"
# Exit code 2 means that the branch does not exist yet. Any other error must not start a new history.
status=0
git ls-remote --exit-code --heads origin metrics > /dev/null || status=$?
if [[ $status -eq 0 ]]; then
  git fetch --depth 1 origin metrics
  git worktree add --detach "$branch" FETCH_HEAD
elif [[ $status -eq 2 ]]; then
  git worktree add --detach "$branch"
  git -C "$branch" checkout --orphan metrics
  git -C "$branch" rm -rfq .
else
  exit "$status"
fi

# A repeated run replaces the line of its commit.
sha="$(jq -r .sha "$metrics")"
touch "$branch/$history"
{ jq -c --arg sha "$sha" 'select(.sha != $sha)' "$branch/$history"; jq -c 'del(.details)' "$metrics"; } > "$branch/history.new"
mv "$branch/history.new" "$branch/$history"
# Only the newest commit keeps its details. The runs of two merges can end in either order.
if [[ "$(jq -rs 'max_by(.date).sha' "$branch/$history")" == "$sha" ]]; then
  cp "$metrics" "$branch/$latest"
fi

git -C "$branch" add "$history" "$latest"
if ! git -C "$branch" diff --cached --quiet; then
  git -C "$branch" \
    -c user.name="github-actions[bot]" \
    -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
    commit -qm "chore: add metrics of ${sha:0:7}"
  git -C "$branch" push origin HEAD:refs/heads/metrics
fi

# The root of the site stays free for a page that presents the mod.
mkdir -p "$site/metrics"
cp "$root/tools/dashboard/index.html" "$branch"/*.json "$branch"/*.jsonl "$site/metrics/"
