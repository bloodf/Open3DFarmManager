#!/usr/bin/env bash
set -Eeuo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)

# Exact-file unit gate for pull requests, pushes and local runs:
#   bash scripts/test-local-ci.sh --changed-tests [--plan] [--only <path>]... <base-sha> <head-sha>
# Runs only the test files added or modified between merge-base(base, head) and
# head. Unchanged contracts, related files and whole suites are not run.
# --only narrows the selection to the intersection with the listed exact paths.
# Go test files have no exact-file runner, so they are reported as unsupported
# and never widened to `go test ./...` or a -run filter.
# The same exact selection runs after the owner declares whole-project
# completion; completion never widens it to check:all or a whole unit suite.
# When no test file changed, the gate reports an explicit skip. Postgres, E2E,
# journey, RTSP framing, simulator and other acceptance tests stay defined but
# are held until that declaration (the default-closed guard in
# .github/workflows/ci.yml). They are listed as deferred, never reported as
# covered.
held_acceptance='Postgres, E2E, journey, RTSP framing, simulator, image and desktop acceptance are held until the owner declares whole-project completion; deferred, not waived.'
pg_marker='OPENFARM_PG_BIN|initdb|pg_ctl|helpers/[A-Za-z0-9_./-]*postgres'
fail_closed() {
  printf 'FAIL CLOSED: %s\n' "$1" >&2
  return 2
}
classify_test() {
  local path=$1
  case "$path" in
    scripts/test-local-ci.sh) printf selftest; return ;;
    scripts/test-local-ci-regression.mjs) printf node; return ;;
    tests/node/pause-control-rtc.test.ts)
      printf 'deferred:DEFERRED/NOT_RUN actual RTC integration, owner-held acceptance'; return ;;
    tests/unit/api-v1-contract.test.ts)
      printf 'deferred:runs under the Postgres suite'; return ;;
    *_test.go)
      printf 'unsupported:Go has no exact-file runner; not run, not covered'; return ;;
    tests/node/*/* | tools/rtsp-ingest/supervisor/*/*) ;;
    tests/node/*.test.ts | tests/unit/pause-authority-tooling.test.ts | \
      tests/unit/pause-authority-timeout.test.ts | \
      tests/helpers/kobralink-rtc/cdp-body.test.ts | \
      tools/rtsp-ingest/supervisor/*.test.ts)
      if grep -Eq "$pg_marker" "$path"; then printf 'deferred:Postgres-dependent'; else printf node; fi
      return ;;
    tests/unit/*.test.ts | infra/sandbox/docs-drift.test.ts)
      if grep -Eq "$pg_marker" "$path"; then printf 'deferred:Postgres-dependent'; else printf vitest; fi
      return ;;
  esac
  printf 'deferred:outside the exact-file unit gate (acceptance, E2E, journey, Go, RTSP or simulator)'
}
safe_path() {
  [[ $1 =~ ^[A-Za-z0-9_][A-Za-z0-9_./-]*$ && $1 != *..* ]]
}
changed_tests() {
  local plan=0
  local -a only=()
  if [[ ${1:-} == --plan ]]; then plan=1; shift; fi
  while [[ ${1:-} == --only ]]; do
    (($# >= 2)) && safe_path "$2" || { fail_closed "unsafe --only path $(printf '%q' "${2:-}")."; return; }
    only+=("$2"); shift 2
  done
  (($# == 2)) || { printf '%s\n' 'Usage: bash scripts/test-local-ci.sh --changed-tests [--plan] [--only <path>]... <base-sha> <head-sha>' >&2; return 2; }
  local base=$1 head=$2 sha merge_base
  for sha in "$base" "$head"; do
    if [[ ! $sha =~ ^[0-9a-f]{40}$ || $sha =~ ^0+$ ]] || ! git -C "$root" cat-file -e "$sha^{commit}" 2>/dev/null; then
      fail_closed "unknown base or head commit $(printf '%q' "$sha"); refusing to guess a test selection."
      return
    fi
  done
  merge_base=$(git -C "$root" merge-base "$base" "$head") || { fail_closed 'base and head share no history.'; return; }
  cd "$root"
  local list
  list=$(mktemp "${TMPDIR:-/tmp}/open3d-changed-tests.XXXXXXXX")
  # Renames count as additions; deletions are skipped.
  if ! git diff --name-only -z --no-renames --diff-filter=d "$merge_base" "$head" -- > "$list"; then
    rm -f "$list"; fail_closed 'git diff failed.'; return
  fi
  local -a node_files=() vitest_files=() selftest=() report=()
  local path kind wanted in_scope
  while IFS= read -r -d '' path; do
    case "$path" in
      *.test.ts | *.test.mjs | *.test.js | *.spec.ts | *_test.go | scripts/test-*) ;;
      *) continue ;;
    esac
    if ((${#only[@]})); then
      in_scope=0
      for wanted in "${only[@]}"; do if [[ $path == "$wanted" ]]; then in_scope=1; fi; done
      ((in_scope)) || continue
    fi
    # Node's test runner expands globs and Vitest treats arguments as filters.
    if ! safe_path "$path"; then
      rm -f "$list"; fail_closed "unsafe test path $(printf '%q' "$path")."; return
    fi
    if [[ ! -f $path || -L $path ]] || [[ ! $(git ls-tree "$head" -- "$path") =~ ^100(644|755)\ blob\  ]]; then
      rm -f "$list"; fail_closed "changed test $path is not a regular file at head and in the worktree."; return
    fi
    kind=$(classify_test "$path")
    case "$kind" in
      node) node_files+=("$path") ;;
      vitest) vitest_files+=("$path") ;;
      selftest) selftest+=("$path") ;;
    esac
    report+=("$kind $path")
  done < "$list"
  rm -f "$list"
  printf 'Changed-test selection %s..%s\n' "$merge_base" "$head"
  if ((!${#report[@]})); then
    if ((${#only[@]})); then
      report=("SKIPPED: none of ${only[*]} was added or modified; no test ran.")
    else
      report=('SKIPPED: no test file was added or modified; no unit test ran.')
    fi
  fi
  printf '%s\n' "${report[@]}" "$held_acceptance"
  if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
    { printf '### Changed-test selection\n\n'; printf -- '- `%s`\n' "${report[@]}"
      printf '\n%s\n' "$held_acceptance"; } >> "$GITHUB_STEP_SUMMARY"
  fi
  ((plan)) && return 0
  if ((${#vitest_files[@]})); then
    local listed
    listed=$(mktemp "${TMPDIR:-/tmp}/open3d-vitest-list.XXXXXXXX")
    npx --no-install vitest list --filesOnly --json="$listed" "${vitest_files[@]}" || { rm -f "$listed"; return 1; }
    # Vitest arguments are substring filters: prove they select exactly these files.
    node --input-type=module - "$root" "$listed" "${vitest_files[@]}" <<'EOF' || { rm -f "$listed"; return 1; }
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
const [root, listed, ...expected] = process.argv.slice(2);
const entries = JSON.parse(readFileSync(listed, 'utf8'));
if (!Array.isArray(entries) || entries.some(entry => typeof entry?.file !== 'string')) {
  throw new Error('Unrecognised vitest list output');
}
const actual = [...new Set(entries.map(entry => relative(root, resolve(root, entry.file))))].sort();
const wanted = [...expected].sort();
if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
  throw new Error(`Vitest selected ${JSON.stringify(actual)}, expected exactly ${JSON.stringify(wanted)}`);
}
EOF
    rm -f "$listed"
    npx --no-install vitest run "${vitest_files[@]}" || return
  fi
  if ((${#node_files[@]})); then
    node --test --test-concurrency=1 --test-timeout=120000 --test-force-exit "${node_files[@]}" || return
  fi
  if ((${#selftest[@]})); then
    bash "$root/scripts/test-local-ci.sh" || return
  fi
  return 0
}
if [[ ${1:-} == --changed-tests ]]; then
  shift
  changed_tests "$@"
  exit
fi
if (($#)); then
  printf '%s\n' 'Usage: bash scripts/test-local-ci.sh [--changed-tests [--plan] [--only <path>]... <base-sha> <head-sha>]' >&2
  exit 2
fi

scratch=$(mktemp -d "${TMPDIR:-/tmp}/open3d-local-ci-test.XXXXXXXX")
fake_modules=0
if [[ ! -d "$root/node_modules" ]]; then
  if mkdir "$root/node_modules"; then fake_modules=1; fi
fi
cleanup() {
  local result=$?
  rm -rf "$scratch"
  if ((fake_modules)); then
    if ! rmdir "$root/node_modules" 2>/dev/null; then
      printf '%s\n' 'Retained node_modules: fixture is no longer an empty directory; no recursive cleanup attempted.' >&2
    fi
  fi
  return "$result"
}
trap cleanup EXIT
mkdir "$scratch/bin"
export LOCAL_CI_REAL_NODE
LOCAL_CI_REAL_NODE=$(command -v node)
pins=$("$LOCAL_CI_REAL_NODE" --input-type=module - "$root" <<'EOF'
import { readFileSync } from 'node:fs';
const root = process.argv[2];
const read = path => readFileSync(`${root}/${path}`, 'utf8');
const workflow = read('.github/workflows/ci.yml');
const dockerfile = read('apps/farm/Dockerfile');
const nodePins = new Set([...workflow.matchAll(/^          node-version: '([0-9]+\.[0-9]+\.[0-9]+)'$/gm)].map(m => m[1]));
const nvmrc = read('.nvmrc').trim();
if (!nodePins.has(nvmrc)) {
  throw new Error('Workflow pins disagree with .nvmrc');
}
const baseMatch = /^FROM node:([0-9]+\.[0-9]+\.[0-9]+)-alpine/m.exec(dockerfile);
if (!baseMatch || !nodePins.has(baseMatch[1])) {
  throw new Error('Workflow pins disagree with Dockerfile base image');
}
console.log(nvmrc, baseMatch[1]);
EOF
)
read -r LOCAL_CI_PIN_NODE LOCAL_CI_PIN_IMAGE_NODE <<< "$pins"
export LOCAL_CI_PIN_NODE LOCAL_CI_PIN_IMAGE_NODE
cat > "$scratch/bin/npm" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$TMPDIR/calls"
if [[ ${LOCAL_CI_FAKE_SIM:-0} == 1 && ${1:-} == ci ]]; then exit 0; fi
exit 42
EOF
cat > "$scratch/bin/node" <<'EOF'
#!/usr/bin/env bash
if [[ ${1:-} == --version ]]; then printf 'v%s\n' "$LOCAL_CI_PIN_NODE"; exit 0; fi
exec "$LOCAL_CI_REAL_NODE" "$@"
EOF
cat > "$scratch/bin/docker" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$TMPDIR/docker-calls"
if [[ $1 == info && ${2:-} == --format ]]; then
  if [[ ${LOCAL_CI_FAKE_SIM:-0} == 1 ]]; then printf '%s\n' x86_64; else printf '%s\n' aarch64; fi
  exit 0
fi
if [[ -n ${LOCAL_CI_FAKE_BASE:-} && $1 == image && ${2:-} == inspect && ${*: -1} == "node:${LOCAL_CI_PIN_IMAGE_NODE}-alpine" ]]; then
  if [[ ${3:-} == --platform ]]; then
    case "$LOCAL_CI_FAKE_BASE" in
      index) printf '%s\n' linux/amd64 ;;
      explicit-error) exit 1 ;;
      explicit-empty) exit 0 ;;
      explicit-mismatch) printf '%s\n' linux/arm64 ;;
    esac
  else
    case "$LOCAL_CI_FAKE_BASE" in
      direct) printf '%s\n' linux/amd64 ;;
      default-mismatch) printf '%s\n' linux/arm64 ;;
      default-empty) exit 0 ;;
      *) printf '%s\n' / ;;
    esac
  fi
  exit 0
fi
if [[ -n ${LOCAL_CI_FAKE_BASE:-} && $1 == build ]]; then exit 43; fi
if [[ ${LOCAL_CI_FAKE_RUNNING:-} == service && $* == *'label=com.docker.compose.service=u1'* ]]; then printf '%s\n' cccccccccccc; exit 0; fi
if [[ ${LOCAL_CI_FAKE_RUNNING:-} == image && $1 == ps && $* == *'{{.Image}}'* ]]; then printf '%s\n' other-project-sv06; exit 0; fi
if [[ ${LOCAL_CI_FAKE_SIM:-0} == 1 ]]; then
  case "$*" in
    *'ps -aq sv06'*) printf '%s\n' aaaaaaaaaaaa ;;
    *'ps -aq u1'*) printf '%s\n' bbbbbbbbbbbb ;;
    *'tail -c'*) printf '%s\n' 'MCU shutdown: Timer too close SECRET_MARKER' ;;
    'inspect --format'*) printf '%s\n' 'running 0 false' ;;
  esac
fi
if [[ ( $1 == image || $1 == container ) && ${2:-} == inspect ]]; then exit 1; fi
exit 0
EOF
chmod +x "$scratch/bin/npm" "$scratch/bin/node" "$scratch/bin/docker"
expect_status() {
  local expected=$1 actual
  shift
  actual=0
  PATH="$scratch/bin:$PATH" TMPDIR="$scratch" bash "$root/scripts/local-ci.sh" "$@" > "$scratch/output" 2>&1 || actual=$?
  [[ $actual == "$expected" ]] || { cat "$scratch/output"; printf 'Expected %s, got %s\n' "$expected" "$actual" >&2; exit 1; }
}
expect_status 2 invalid
expect_status 2 all
expect_status 2 klipper --containers
expect_status 2 code --unknown
expect_status 2 image --containers
grep -q 'pass --allow-emulation' "$scratch/output"
expect_status 2 image --containers --allow-emulation
grep -q 'preinstall linux/amd64 base image' "$scratch/output"
if grep -q '^build ' "$scratch/docker-calls"; then exit 1; fi
for mode in direct index; do
  : > "$scratch/docker-calls"
  export LOCAL_CI_FAKE_BASE=$mode
  expect_status 43 image --containers --allow-emulation
  grep -q '^build --platform linux/amd64 ' "$scratch/docker-calls"
  if [[ $mode == index ]]; then
    [[ $(grep -c '^image inspect --platform linux/amd64 ' "$scratch/docker-calls") == 1 ]]
  elif grep -q '^image inspect --platform ' "$scratch/docker-calls"; then exit 1; fi
done
for mode in explicit-error explicit-empty explicit-mismatch default-mismatch default-empty; do
  : > "$scratch/docker-calls"
  export LOCAL_CI_FAKE_BASE=$mode
  expect_status 2 image --containers --allow-emulation
  if grep -q '^build ' "$scratch/docker-calls"; then exit 1; fi
done
unset LOCAL_CI_FAKE_BASE
expect_status 42 code
[[ $(cat "$scratch/calls") == 'ci --ignore-scripts' ]]
if grep -q 'Selected local job(s) passed' "$scratch/output"; then exit 1; fi
ledger=$(sed -n 's/^Evidence ledger: //p' "$scratch/output")
[[ $ledger == "$scratch"/open3d-local-ci.* && -f $ledger/disk-before.txt && -f $ledger/disk-after.txt ]]
export LOCAL_CI_FAKE_SIM=1
for running in service image; do
  : > "$scratch/docker-calls"
  LOCAL_CI_FAKE_RUNNING=$running expect_status 2 klipper --containers --simulator
  grep -q 'another simulator is running' "$scratch/output"
  if grep -q '^compose .* up ' "$scratch/docker-calls"; then exit 1; fi
done
expect_status 42 klipper --containers --simulator
ledger=$(sed -n 's/^Evidence ledger: //p' "$scratch/output")
[[ -f $ledger/simulator-failure.log ]]
grep -q '"timer-too-close":1' "$ledger/simulator-failure.log"
if grep -q SECRET_MARKER "$ledger/simulator-failure.log"; then exit 1; fi
grep -q 'down --volumes --remove-orphans' "$scratch/docker-calls"
printf '%s\n' 'Local CI argument, opt-in, failure propagation and cleanup ledger checks passed.'
