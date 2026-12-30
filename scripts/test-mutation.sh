#!/usr/bin/env bash
# Mutation test: changes one Lua file in many small ways and checks that the tests notice.
#
#   test-mutation.sh squirrel_madness/scripts/squirrels/variant.lua
#
# It builds the mod once, and puts each change into a copy of the built mod.
# For each change it runs the tests of that file first, then all fast tests, and then the slow ones. It stops at the first failure.
# It writes the results to mutation-reports/, as a web page and as data. It needs the Linux version of Factorio: FACTORIO_LINUX_PATH in .env.local,
# or FACTORIO_PATH. Your working files stay unchanged.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

LMUT_VERSION=0.0.7
LMUT_SHA256=344f97605d7c4522a431e164408bb59147f1428d0f94c1aea4944895ba88f3f6

# The mod in which the tests run. Each change gets a copy of its own, see below.
MOD="${BUILT_MOD:-}"

# Tests with a tag "slow_…" simulate a long time in the game. All tests with the same tag form one part of the suite,
# and all tests without such a tag form another one. So no test gets lost when somebody renames or adds a group.
# The built mod also contains the tests in TypeScript.
find_slow_tags() {
  mapfile -t slow_tags < <(grep -rhoE --include='*.lua' '\btags\("slow_[a-z_]+"\)' "$MOD/tests" | cut -d'"' -f2 | sort -u)
  if [[ ${#slow_tags[@]} -eq 0 ]]; then
    echo "Error: no test has a tag \"slow_…\"" >&2
    exit 1
  fi
}

# run_tests [option or filter...]
# Runs in a subshell, so that the lock on the CPU ends with it.
run_tests() (
  # Factorio with one CPU is several times faster here than Factorio with all CPUs, because its threads slow each other down.
  # Each one locks its CPU, and waits when all are in use, also by another run of this script.
  while true; do
    for cpu in $(shuf -i "0-$(($(nproc --all) - 1))"); do
      exec 9< "/sys/devices/system/cpu/cpu$cpu"
      if flock -n 9; then break 2; fi
    done
    sleep 0.2
  done

  # On a busy computer, factorio-test-cli gives up when Factorio does not start within 10 seconds. This says nothing about the tests, so try again.
  # A change can also cause this, for example an endless loop while the mod loads, so give up after some minutes.
  for _ in {1..20}; do
    data="$(mktemp -d -p "$RUN_DIR")"
    mkdir "$data/mods"
    cp tools/factorio-test/*.zip "$data/mods/"
    status=0
    taskset -c "$cpu" node "$REPO/node_modules/factorio-test-cli/cli.js" run --factorio-path "$FACTORIO_PATH" \
      --data-directory "$data" --mod-path "$MOD" --no-output-file --bail 1 "$@" > "$data/output.txt" 2>&1 || status=$?
    if ! grep -q 'no test run started within' "$data/output.txt"; then break; fi
  done
  # When the game stops after the tests, FactorioTest calls the run a success. The copy of the repository has no node_modules.
  if [[ $status -eq 0 ]]; then
    NODE_PATH="$REPO/node_modules" node -e 'process.exitCode = require("./scripts/test-factorio.js").checkGameEndedWell(process.argv[1])' \
      "$data/factorio-current.log" >> "$data/output.txt" 2>&1 || status=1
  fi
  # Prints everything at once, because lines from slow parts that run at the same time would mix, and check_parts would miss a test.
  cat "$data/output.txt"
  if grep -q ' 0 passed' "$data/output.txt"; then
    echo "Error: no test passed" >&2
    status=1
  fi
  exit "$status"
)

# Stops a process and everything that it started.
kill_tree() {
  local child children
  children="$(pgrep -P "$1" || true)"
  kill "$1" 2>/dev/null || true
  for child in $children; do kill_tree "$child"; done
}

# Runs all tests in parts: first the fast ones, then the slow parts at the same time. Stops at the first failure.
# Runs in a subshell, so that `wait` and `jobs` see only the slow parts.
run_parts() (
  run_tests --tag-blacklist "${slow_tags[@]}" || exit 1
  # Without process groups of their own (set -m): after a timeout, lua-mutation-test kills only the group of this script.
  # A Factorio that survives keeps its CPU, and later changes wait for it until their own timeout.
  for tag in "${slow_tags[@]}"; do run_tests --tag-whitelist "$tag" & done
  for tag in "${slow_tags[@]}"; do
    if ! wait -n; then
      for job in $(jobs -p); do kill_tree "$job"; done
      wait
      exit 1
    fi
  done
)

passed_tests() {
  sed -nE 's/^PASS (.*) \([0-9.]+ ?(ms|s|m)\)$/\1/p' "$1" | sort
}

# Fails when a test of the full suite is in no part, or in two.
check_parts() {
  run_parts > "$RUN_DIR/parts.txt" &
  local parts=$!
  run_tests > "$RUN_DIR/full.txt" || { cat "$RUN_DIR/full.txt"; wait; return 1; }
  wait "$parts" || { cat "$RUN_DIR/parts.txt"; return 1; }
  if [[ -z "$(passed_tests "$RUN_DIR/full.txt")" ]]; then
    echo "Error: the output of the full suite names no passed test" >&2
    return 1
  fi
  if ! diff <(passed_tests "$RUN_DIR/full.txt") <(passed_tests "$RUN_DIR/parts.txt"); then
    echo "Error: the parts of the suite (>) do not contain the same tests as the full suite (<)" >&2
    return 1
  fi
}

# lua-mutation-test calls this for each change, in a copy of the repository.
if [[ "${1:-}" == "--run-tests" ]]; then
  if [[ -n "${ONLY_REPORT:-}" ]]; then exit; fi
  # lua-mutation-test does not read the output while the tests run. The output of all tests fills the pipe, and then they
  # would hang until the timeout, which counts as noticed.
  exec > /dev/null 2>&1
  RUN_DIR="$(mktemp -d)"
  trap 'rm -rf "$RUN_DIR"' EXIT
  # A new build for each change would only copy the changed Lua file, because TypeScript does not read Lua files. So do only that.
  # Hard links save the time to copy the other files. The option removes the link first, so the built mod itself stays as it is.
  MOD="$RUN_DIR/squirrel_madness"
  cp -rl "$BUILT_MOD" "$MOD"
  cp --remove-destination "$2" "$MOD/${2#squirrel_madness/}"
  find_slow_tags
  own_tests="${2/scripts/tests}"
  own_tests="${own_tests%.lua}_test.lua"
  if [[ -f "$own_tests" ]]; then
    # The names of the describe blocks, as Lua patterns.
    mapfile -t filters < <(sed -nE 's/^describe\("([^"]+)".*/\1/p' "$own_tests" | sed 's/[^[:alnum:]]/./g')
    # The slow ones among them run later, with the other slow tests.
    run_tests --tag-blacklist "${slow_tags[@]}" -- "${filters[@]}" || exit 1
  fi
  run_parts || exit 1
  exit
fi

if [[ $# -ne 1 || "$1" != squirrel_madness/scripts/*.lua || ! -f "$1" ]]; then
  echo "Usage: test-mutation.sh squirrel_madness/scripts/<path of the Lua file>" >&2
  exit 1
fi
if [[ -f .env.local ]]; then
  # shellcheck disable=SC1091
  source .env.local
fi
export FACTORIO_PATH="${FACTORIO_LINUX_PATH:-${FACTORIO_PATH:-}}"
if [[ ! -x "$FACTORIO_PATH" || "$FACTORIO_PATH" == *.exe ]]; then
  echo "Error: set FACTORIO_LINUX_PATH in .env.local to a Linux Factorio binary" >&2
  exit 1
fi

export REPO="$PWD"
cache="$REPO/node_modules/.cache/lua-mutation-test-$LMUT_VERSION"
# The lock is for a second run that starts during the download.
mkdir -p "${cache%/*}"
exec 8> "$cache.lock"
flock 8
if [[ ! -d "$cache" ]]; then
  mkdir -p "$cache.part"
  curl -sSfL --retry 3 -o "$cache.part/lmut.tar.gz" \
    "https://github.com/lua-mutation-test/lua-mutation-test/releases/download/v$LMUT_VERSION/lua-mutation-test-x86_64-unknown-linux-gnu.tar.gz"
  echo "$LMUT_SHA256  $cache.part/lmut.tar.gz" | sha256sum --check --quiet
  tar -xzf "$cache.part/lmut.tar.gz" -C "$cache.part"
  mv "$cache.part" "$cache"
fi
exec 8>&-

# All files of this run are in here, so that two runs at the same time do not disturb each other.
TMPDIR="$(mktemp -d)"
export TMPDIR
trap 'rm -rf "$TMPDIR"' EXIT

RUN_DIR="$TMPDIR"
inputs=(factorio-test.json scripts squirrel_madness src tooling tools tsconfig.base.json)
commit="$(git rev-parse HEAD)"
# Also lists new files that git does not know yet, because they are copied too.
if [[ -n "$(git status --porcelain --untracked-files=all -- "${inputs[@]}" pnpm-lock.yaml)" ]]; then commit+="-dirty"; fi
mkdir "$TMPDIR/repo"
cp -r "${inputs[@]}" "$TMPDIR/repo/"
cd "$TMPDIR/repo"

# Builds in the copy, so that a build at the same time in the repository does not disturb it.
# Then the built mod leaves the copy, because lua-mutation-test copies all of it again for each change.
ln -s "$REPO/node_modules" node_modules
node tooling/build-mod.ts --tests
rm node_modules
export BUILT_MOD="$TMPDIR/squirrel_madness"
mv dist/squirrel_madness "$BUILT_MOD"
rmdir dist
# Each change replaces this file in the built mod.
cmp "$1" "$BUILT_MOD/${1#squirrel_madness/}"
MOD="$BUILT_MOD"
find_slow_tags
check_parts

cat > "$TMPDIR/config.toml" <<TOML
source_globs = ["$1"]
test_globs = ["squirrel_madness/tests/**/*_test.lua"]
TOML

# mutate <Lua file> <report format> <report file>
mutate() {
  local status=0
  "$cache/lua-mutation-test" --config "$TMPDIR/config.toml" run . --test-command "bash scripts/test-mutation.sh --run-tests $1" \
    --timeout 600 --workers "${WORKERS:-4}" --report-format "$2" --report-output "$3" || status=$?
  # Exit code 1 means that tests missed a change. That is a result, not an error.
  [[ $status -le 1 ]]
}

report="$REPO/mutation-reports/$(sed 's|^squirrel_madness/scripts/||; s|\.lua$||; s|/|-|g' <<< "$1")"
mkdir -p "$REPO/mutation-reports"
# The score of the tool also counts changes that no test can notice, so print only ours.
mutate "$1" json "$TMPDIR/report.json" | sed -u '/^Mutation score/d'
# The tool writes one format per run. It remembers the results, so the second run tests nothing.
ONLY_REPORT=1 mutate "$1" html "$report.html" > /dev/null
node scripts/mutation-results.js "$TMPDIR/report.json" "$1" "$commit" "$report.json"
echo "Results: ${report#"$REPO/"}.json, ${report#"$REPO/"}.html"
