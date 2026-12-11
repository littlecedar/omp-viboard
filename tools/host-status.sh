#!/usr/bin/env bash
# Record a host-pins failure, a watcher fault, or a heartbeat on the
# host-pins/status branch. status.json is the machine record the watcher's
# known-bad guard reads; heartbeat.json is written only on no-op ticks and
# never overwrites status.json.
set -euo pipefail
state=$1 version=${2:-} reason=${3:-} jobs=${4:-} run=${5:-} ex=${6:-}
git fetch -q --depth 1 --force origin host-pins/status:refs/remotes/status 2>/dev/null || true
parent=$(git rev-parse -q --verify refs/remotes/status || true)
file=status.json
if [ "$state" = heartbeat ]; then
  file=heartbeat.json
  json=$(jq -cn --arg t "$(date -u +%FT%TZ)" '{at:$t}')
else
  json=$(jq -cn --arg s "$state" --arg v "$version" --arg r "$reason" --arg j "$jobs" \
    --arg c "$(jq -r '.devDependencies["@oh-my-pi/pi-coding-agent"]' package.json)" \
    --arg t "$(date -u +%FT%TZ)" \
    --arg u "${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/$run" \
    --arg x "$([ -n "$ex" ] && tail -80 "$ex" || true)" \
    '{state:$s,version:$v,current:$c,reason:$r,failed_jobs:$j,at:$t,run:$u,excerpt:$x}')
fi
blob=$(printf '%s\n' "$json" | git hash-object -w --stdin)
entries=""
if [ -n "$parent" ]; then
  entries=$(git ls-tree "$parent" | sed -E "/\t${file//./\\.}\$/d")
fi
tree=$( { [ -n "$entries" ] && printf '%s\n' "$entries"; \
  printf '100644 blob %s\t%s\n' "$blob" "$file"; } | git mktree)
if [ -n "$parent" ]; then c=$(git commit-tree "$tree" -p "$parent" -m "$state $version")
else c=$(git commit-tree "$tree" -m "$state $version"); fi
git push -q --force origin "$c:refs/heads/host-pins/status"
