#!/usr/bin/env bash
# CI-only checks. The Concord route preview runs with sockets and downloads disabled.
set -euo pipefail
case "${1:-}" in
  cvr)
    repository=clash-verge-rev/clash-verge-rev
    revision=a5f58a7f5a95eb59cba5e6b7bbe3bb858185c8fd
    package=clash-verge-profile-script
    crate=crates/clash-verge-profile-script
    ;;
  concord)
    repository=concord-net/concord
    revision=1a5fa60285bc2a864a5cd539c55a81f13b31eba0
    package=concord-tunnel
    crate=crates/tunnel
    ;;
  *) printf 'usage: bash tests/host-ci/check.sh {cvr|concord}\n' >&2; exit 2 ;;
esac
[[ "${CI:-}" == true && "$(uname -s)" == Linux ]] || {
  printf 'This entry is only for Linux CI; do not run it locally.\n' >&2; exit 2;
}
: "${RUNNER_TEMP:?GitHub Actions RUNNER_TEMP is required}"
for command in node cargo git timeout mktemp tee; do command -v "$command" >/dev/null; done
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
work=$(mktemp -d "$RUNNER_TEMP/routekit-host-$1.XXXXXX")
finish() {
  status=$?
  if (( status == 0 )); then
    rm -rf -- "$work"
  else
    printf 'Host check failed (%s); evidence retained at %s\n' "$status" "$work" >&2
  fi
  exit "$status"
}
trap finish EXIT
printf 'Host: %s @ %s; evidence: %s\n' "$repository" "$revision" "$work"
node "$root/tests/host-ci/fixtures.cjs" prepare "$1" "$work"
# Disable prompting and inherited GitHub authentication headers. Only public pinned source.
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false
public_git() { git -c credential.helper= -c http.extraHeader= "$@"; }
public_git init -q "$work/upstream"
timeout --kill-after=15s 5m git -c credential.helper= -c http.extraHeader= \
  -C "$work/upstream" fetch --depth=1 "https://github.com/$repository.git" "$revision"
public_git -C "$work/upstream" checkout -q --detach FETCH_HEAD
[[ "$(public_git -C "$work/upstream" rev-parse HEAD)" == "$revision" ]]
# Add an example only to the disposable upstream checkout; no manifest/lockfile edits.
example="$work/upstream/$crate/examples/routekit_host_ci"
mkdir -p "$example"
cp "$root/tests/host-ci/$1.rs" "$example/main.rs"
if [[ "$1" == concord ]]; then
  cp "$root/tests/host-ci/concord_switch.rs" "$example/concord_switch.rs"
fi
export CARGO_TARGET_DIR="$work/target" CARGO_NET_GIT_FETCH_WITH_CLI=true
# --locked rejects any dependency drift, and pipefail propagates build/panic/timeouts.
(
  cd "$work/upstream"
  timeout --kill-after=30s 30m cargo +stable run --locked -p "$package" \
    --example routekit_host_ci -- "$root" "$work"
) 2>&1 | tee "$work/cargo.log"
if [[ "$1" == cvr ]]; then
  node "$root/tests/host-ci/fixtures.cjs" verify cvr "$work"
fi
printf 'PASS: %s @ %s (synthetic data; no network routing)\n' "$repository" "$revision"
