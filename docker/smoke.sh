#!/bin/sh
# Linux CI only. Use throwaway storage and an offline HTTP fixture. Never touch a real account.
set -eu
image=${1:?supply the locally built image}
target=/app/llbot/data
fixture=$(mktemp -d)
volume=$(docker volume create)
trap 'docker volume rm "$volume" >/dev/null' EXIT
mkdir "$fixture/data" "$fixture/outside"

docker run --rm --network none -i -v "$volume:$target" --entrypoint node "$image" --input-type=module < docker/lock-smoke.mjs

smoke() {
  docker run --rm --network none -i --entrypoint node "$@" "$image" --input-type=module < docker/smoke.mjs
}

# The original named volume scenario, covering first boot and re-use.
smoke -v "$volume:$target"
smoke -v "$volume:$target"

# The same root-owned bind mount that previously failed at instances/default.
bind="$fixture/data:$target"
outside="$fixture/outside:/outside"
docker run --rm --network none -v "$bind" -v "$outside" --entrypoint sh "$image" -ec '
  cd /app/llbot/data
  mkdir -p instances state/nested
  chown 0:0 . instances
  chmod 700 . instances
  echo keep > state/existing
  chmod 400 state/existing
  echo outside > /outside/guard
  ln -s /outside/guard state/link
  ln /outside/guard state/hardlink 2>/dev/null || {
    echo guard > unknown-file
    ln unknown-file state/hardlink
  }
  echo untouched > /outside/nested
'
# A real extra mount may be on the same device as its parent.
nested="$fixture/outside:$target/state/nested"
smoke -v "$bind" -v "$nested" -v "$outside" -e PUID=1026 -e PGID=100
docker run --rm --network none -v "$bind" -v "$outside" --entrypoint sh "$image" -ec '
  cd /app/llbot/data
  test "$(stat -c %u:%g state/existing)" = 1026:100
  test "$(cat state/existing)" = keep
  test "$(stat -c %u:%g /outside/guard)" = 0:0
  test "$(stat -c %u:%g /outside/nested)" = 0:0
  test "$(stat -c %u:%g state/hardlink)" = 0:0
  test -L state/link
  sha256sum instances/default/plugins.json > /outside/checksum
'
# Change identity on the existing data, keeping config and state.
smoke -v "$bind" -v "$nested" -v "$outside" -e PUID=2001 -e PGID=2002
docker run --rm --network none -v "$bind" -v "$outside" --entrypoint sh "$image" -ec '
  cd /app/llbot/data
  test "$(stat -c %u:%g state/existing)" = 2001:2002
  test "$(cat state/existing)" = keep
  sha256sum -c /outside/checksum
'

reject() {
  expected=$1
  shift
  if docker run --rm --network none "$@" "$image" > "$fixture/rejected" 2>&1; then
    echo "Unexpected startup success ($expected)" >&2
    exit 1
  fi
  grep -F "$expected" "$fixture/rejected" || { cat "$fixture/rejected" >&2; exit 1; }
}
reject 'PUID must' -v "$bind" -e PUID=0
reject 'PGID must' -v "$bind" -e PGID=invalid
reject 'read-only' -v "$bind:ro"
reject 'system directory' -e LLBOT_DATA_DIR=/
reject 'matching PUID' --user 1001:1001 -e PUID=1002
echo "Volume migration, mount boundaries, invalid IDs and read-only checks passed"
