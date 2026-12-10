#!/usr/bin/env bash
# Refresh ViBoard's four @oh-my-pi dev pins to the newest upstream omp release
# in a throwaway worktree of origin/main. The default run rehearses: resolve,
# pin, gate, apply the release edits, gate the edited tree, print the diff and
# stop. --release, passed only by the systemd unit, commits, pushes a branch,
# opens a PR for the merge queue to squash, waits, and tags the merged commit.
set -euo pipefail

REPO=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
RELEASE=0
case "${1:-}" in
  --release) RELEASE=1 ;;
  --dry-run) ;;
  "") ;;
  *) echo "usage: $0 [--release|--dry-run]" >&2; exit 2 ;;
esac

log() { printf '%s host-refresh: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "error: $*"; exit 1; }

# a. One run at a time; a concurrent run is a skip, not a failure.
exec 9>"${XDG_RUNTIME_DIR:-/tmp}/omp-viboard-host-refresh.lock"
flock -n 9 || { log "another run in progress; skipping"; exit 0; }

# a2. Repo-level guards before any work: a refresh must not start while its
# predecessor PR is open, and a merge that landed untagged is tagged before
# the next release bumps past it.
git -C "$REPO" fetch --quiet --prune origin main || die "fetch failed"
open=$(git -C "$REPO" ls-remote --heads origin 'refs/heads/host-refresh/*') \
  || die "ls-remote branches failed"
[ -z "$open" ] || { log "a refresh PR is open; skipping"; exit 0; }
vmain=$(git -C "$REPO" show origin/main:package.json | jq -r .version) \
  || die "cannot read version at origin/main"
[[ $vmain =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "origin/main version '$vmain' is not X.Y.Z"
tags=$(git -C "$REPO" ls-remote --tags origin "refs/tags/v$vmain") \
  || die "ls-remote tags failed"
if [ -z "$tags" ]; then
  cat_v=$(git -C "$REPO" show origin/main:.omp-plugin/marketplace.json | jq -r '.plugins[0].version') \
    || die "cannot read catalog version at origin/main"
  cat_ref=$(git -C "$REPO" show origin/main:.omp-plugin/marketplace.json | jq -r '.plugins[0].source.ref') \
    || die "cannot read catalog ref at origin/main"
  if [ "$cat_v" != "$vmain" ] || [ "$cat_ref" != "v$vmain" ]; then
    log "origin/main $vmain has a lagging catalog ($cat_v/$cat_ref); leaving it untagged"
  else
    git -C "$REPO" tag -a "v$vmain" -m "ViBoard $vmain" origin/main \
      || die "repair tag failed"
    git -C "$REPO" push origin "v$vmain" || die "repair tag push failed"
    log "repaired the missing tag v$vmain"
  fi
fi

# b. Resolve upstream: npm latest (the installable artifact) and the GitHub
# release tag (release notes). The installed omp binary is never the source.
UA='omp-viboard-host-refresh'
npm_json=$(curl -fsS --retry 3 --max-time 30 -H "User-Agent: $UA" \
  'https://registry.npmjs.org/@oh-my-pi%2fpi-coding-agent/latest') \
  || die "npm registry unreachable"
npm_v=$(jq -r '.version // empty' <<<"$npm_json")

gh_v=''
if command -v gh >/dev/null 2>&1; then
  gh_v=$(gh api repos/can1357/oh-my-pi/releases/latest --jq '.tag_name' 2>/dev/null \
    | sed 's/^v//') || gh_v=''
fi
if [ -z "$gh_v" ]; then
  gh_v=$(curl -fsS --retry 3 --max-time 30 \
    -H 'Accept: application/vnd.github+json' -H "User-Agent: $UA" \
    'https://api.github.com/repos/can1357/oh-my-pi/releases/latest' \
    | jq -r '.tag_name // empty' | sed 's/^v//') \
    || die "GitHub releases unreachable"
fi

# c. Validate and cross-check.
semver='^[0-9]+\.[0-9]+\.[0-9]+$'
[[ $npm_v =~ $semver ]] || die "npm latest '$npm_v' is not X.Y.Z"
[[ $gh_v =~ $semver ]] || die "GitHub latest '$gh_v' is not X.Y.Z"
[ "$npm_v" = "$gh_v" ] \
  || die "npm latest $npm_v disagrees with GitHub latest $gh_v; retry next run"

# d. Base commit and no-op.
git -C "$REPO" fetch --quiet --prune origin main || die "git fetch failed"
base=$(git -C "$REPO" rev-parse refs/remotes/origin/main)
base_json=$(git -C "$REPO" show "$base":package.json)
base_v=$(jq -r .version <<<"$base_json")
[[ $base_v =~ $semver ]] || die "origin/main version '$base_v' is not X.Y.Z"
mapfile -t pins < <(jq -r '.devDependencies | to_entries[]
  | select(.key | startswith("@oh-my-pi/")) | .value' <<<"$base_json")
[ "${#pins[@]}" -eq 4 ] || die "expected four @oh-my-pi pins, found ${#pins[@]}"
up_to_date=1
for p in "${pins[@]}"; do [ "$p" = "$npm_v" ] || up_to_date=0; done
if [ "$up_to_date" = 1 ]; then
  log "up to date: pins already $npm_v"
  exit 0
fi

# e. Throwaway worktree; the live checkout is never read or written.
tmp=''
wt=''
cleanup() {
  if [ -n "$wt" ]; then
    git -C "$REPO" worktree remove --force "$wt" >/dev/null 2>&1 || true
    git -C "$REPO" worktree prune >/dev/null 2>&1 || true
  fi
  [ -n "$tmp" ] && rm -rf "$tmp"
}
trap cleanup EXIT
tmp=$(mktemp -d "$HOME/.cache/omp-viboard-host-refresh.XXXXXX")
wt="$tmp/wt"
log "upstream omp $npm_v; base $base ($base_v); worktree $wt"
git -C "$REPO" worktree add --quiet --detach "$wt" "$base" || die "worktree add failed"

# f. Pins and gate, in the worktree only.
(
  cd "$wt"
  bun install --frozen-lockfile
  bun add -d --exact \
    "@oh-my-pi/pi-coding-agent@$npm_v" \
    "@oh-my-pi/pi-natives@$npm_v" \
    "@oh-my-pi/pi-tui@$npm_v" \
    "@oh-my-pi/pi-utils@$npm_v"
  bun run check
) || die "pin or gate failed in the worktree; nothing pushed"

bad=$(jq --arg v "$npm_v" '[.devDependencies | to_entries[]
  | select(.key | startswith("@oh-my-pi/")) | select(.value != $v)] | length' \
  "$wt/package.json")
[ "$bad" = 0 ] || die "pins did not land on $npm_v"

# g. Next patch version and the release anchors.
next=$(awk -F. '{print $1"."$2"."$3+1}' <<<"$base_v")
[[ $next =~ $semver ]] || die "next version '$next' is not X.Y.Z"
# The installed host is a cross-check only; ignore a bun-run shim on PATH.
omp_v=$(PATH=$(printf '%s' "$PATH" | sed -E 's#[^:]*/node_modules/\.bin:##g') \
  omp --version 2>/dev/null | sed -n 's|^omp/||p' || true)
[ -n "$omp_v" ] || omp_v='unknown'

sed -i -E "0,/\"version\": \"[0-9]+\.[0-9]+\.[0-9]+\"/s//\"version\": \"$next\"/" \
  "$wt/package.json"
jq -e --arg v "$next" '.version == $v' "$wt/package.json" >/dev/null \
  || die "package.json version did not update"

jq --arg v "$next" --arg ref "v$next" \
  '.plugins[0].version = $v | .plugins[0].source.ref = $ref' \
  "$wt/.omp-plugin/marketplace.json" > "$tmp/marketplace.json"
mv "$tmp/marketplace.json" "$wt/.omp-plugin/marketplace.json"
jq -e --arg v "$next" --arg ref "v$next" \
  '.plugins[0].version == $v and .plugins[0].source.ref == $ref' \
  "$wt/.omp-plugin/marketplace.json" >/dev/null \
  || die "marketplace catalog did not update"

# The installed URL may use either the old `viboard` name (which GitHub redirects) or `omp-viboard`.
readme_ref='(omp-)?viboard\.git#v[0-9]+\.[0-9]+\.[0-9]+'
[ "$(grep -cE "$readme_ref" "$wt/README.md")" -eq 1 ] \
  || die "README fallback tag not found exactly once"
sed -i -E "s|((omp-)?viboard\.git#)v[0-9]+\.[0-9]+\.[0-9]+|\1v$next|" "$wt/README.md"
grep -qE "(omp-)?viboard\.git#v$next" "$wt/README.md" || die "README fallback tag did not update"

awk -v v="$npm_v" -v o="$omp_v" -v n="$next" '
  /^- Current pin state:/ {
    print "- Current pin state: all four host packages pinned `" v "` (newest upstream omp); the"
    print "  installed host is `omp/" o "` (cross-check only). Pins are exact, never caret ranges."
    skip = 1
    found_pin = 1
    next
  }
  skip && /^  / { next }
  {
    skip = 0
    if ($0 ~ /^- Current state: /) {
      sub(/`main` at `[0-9]+\.[0-9]+\.[0-9]+`/, "`main` at `" n "`")
      sub(/newest tag `v[0-9]+\.[0-9]+\.[0-9]+`/, "newest tag `v" n "`")
      found_state = 1
    } else if ($0 ~ /^  `v[0-9]+\.[0-9]+\.[0-9]+`; the README/) {
      sub(/^  `v[0-9]+\.[0-9]+\.[0-9]+`/, "  `v" n "`")
    } else if ($0 ~ /AGPL-3\.0-only, version `[0-9]+\.[0-9]+\.[0-9]+`/) {
      sub(/version `[0-9]+\.[0-9]+\.[0-9]+`/, "version `" n "`")
      found_version = 1
    }
    print
  }
  END { exit (found_pin && found_state && found_version) ? 0 : 1 }
' "$wt/AGENTS.md" > "$tmp/AGENTS.md" || die "AGENTS state lines not found"
mv "$tmp/AGENTS.md" "$wt/AGENTS.md"
grep -q "^- Current pin state: all four host packages pinned \`$npm_v\`" "$wt/AGENTS.md" \
  || die "AGENTS pin line did not update"
grep -q "^- Current state: \`main\` at \`$next\`; newest tag \`v$next\`" "$wt/AGENTS.md" \
  || die "AGENTS current-state line did not update"
grep -q "^  \`v$next\`; the README's" "$wt/AGENTS.md" \
  || die "AGENTS catalog pin did not update"
grep -q "AGPL-3.0-only, version \`$next\`" "$wt/AGENTS.md" \
  || die "AGENTS package version did not update"
# The newest-tag install example carries a literal tag; move it with the release.
agents_ref='github\.com/littlecedar/omp-viboard\.git#v[0-9]+\.[0-9]+\.[0-9]+'
[ "$(grep -cE "$agents_ref" "$wt/AGENTS.md")" -eq 1 ] \
  || die "AGENTS install tag not found exactly once"
sed -i -E "s|(omp-viboard\.git#)v[0-9]+\.[0-9]+\.[0-9]+|\1v$next|" "$wt/AGENTS.md"
grep -q "omp-viboard\.git#v$next  # newest tag" "$wt/AGENTS.md" \
  || die "AGENTS install tag did not update"

# C locale: the literal below is C-ordered; the service's en_US locale sorts differently.
changed=$(git -C "$wt" diff --name-only | LC_ALL=C sort | tr '\n' ' ')
[ "$changed" = ".omp-plugin/marketplace.json AGENTS.md README.md bun.lock package.json " ] \
  || die "unexpected changed files: $changed"

# h. Gate the edited tree: the tag must point at a gate-verified release tree,
# and the marketplace test reads the rewritten package/catalog pair.
( cd "$wt" && bun run check ) \
  || die "final gate failed in the edited worktree; nothing pushed"

# i. Rehearse by default; only --release publishes.
if [ "$RELEASE" = 0 ]; then
  log "rehearsal: proposed release v$next (omp $npm_v)"
  git -C "$wt" --no-pager diff --stat
  git -C "$wt" --no-pager diff
  log "rehearsal: nothing committed, opened, tagged or pushed; rerun with --release to publish"
  exit 0
fi

# j. Commit, tag, guards, push tag first then main.
git -C "$wt" add package.json bun.lock README.md AGENTS.md .omp-plugin/marketplace.json
git -C "$wt" commit --quiet -F - <<EOF
Refresh the host pins to omp $npm_v and release $next

Pins come from npm's latest dist-tag for @oh-my-pi/pi-coding-agent,
cross-checked with the GitHub release. Both gates ran green in this
throwaway worktree of origin/main, before and after the release edits:
tsc --noEmit and the full bun test suite. The catalog, README fallback
tag and AGENTS release anchors advance to $next.
EOF
# j. Publish through a PR: the merge queue squashes it, and only then is the
# squashed origin/main commit tagged. The bot needs no bypass and never pushes main.
v=$(jq -r .version "$wt/package.json")
branch="host-refresh/v$v"
subject=$(git -C "$wt" log -1 --format=%s)
origin_url=$(git -C "$wt" config --get remote.origin.url || true)
case "$origin_url" in
  *github.com/*) ;;
  *) die "origin is not a GitHub URL: $origin_url" ;;
esac
slug=${origin_url#*github.com/}
slug=${slug%.git}

git -C "$wt" switch -c "$branch" || die "branch create failed"
git -C "$wt" push -u origin "$branch" || die "branch push failed"

pr_url=$(gh -R "$slug" pr create --base main --head "$branch" --title "$subject" \
  --body "Automated pin refresh from tools/host-refresh.sh.") || die "PR create failed"
pr=${pr_url##*/}
# The queue refuses --delete-branch; the repo deletes head branches on merge,
# which the next run's single-flight guard depends on.
gh -R "$slug" pr merge "$pr" --auto --squash || die "auto-merge not enabled"

# k. Bounded wait for the queue. Never tag a commit that is not on origin/main;
# a red check or a stuck queue leaves the PR for a human and the next run skips.
deadline=$((SECONDS + 1200))
while :; do
  state=$(gh -R "$slug" pr view "$pr" --json state -q .state) \
    || die "PR state read failed"
  [ "$state" = MERGED ] && break
  [ "$state" = CLOSED ] && die "PR $pr was closed without merging; nothing tagged"
  if [ "$(gh -R "$slug" pr view "$pr" --json mergeStateStatus -q .mergeStateStatus)" = DIRTY ]; then
    log "PR $pr is out of date; rebasing the branch once"
    git -C "$wt" fetch --quiet origin main || die "fetch failed before rebase"
    new_base_v=$(git -C "$wt" show origin/main:package.json | jq -r .version)
    [ "$new_base_v" = "$base_v" ] \
      || die "origin/main moved to $new_base_v; left PR $pr open for a human"
    if git -C "$wt" pull --rebase --quiet origin main; then
      git -C "$wt" push --force-with-lease origin "$branch" || die "re-push failed"
    else
      git -C "$wt" rebase --abort >/dev/null 2>&1 || true
      die "rebase conflicted on PR $pr; left open for a human"
    fi
  fi
  if [ $SECONDS -ge $deadline ]; then
    die "queue did not merge $pr within 20m; PR left queued, nothing tagged"
  fi
  sleep 20
done

git -C "$wt" fetch --quiet origin main || die "fetch failed before tag"
merged_v=$(git -C "$wt" show origin/main:package.json | jq -r .version)
[ "$merged_v" = "$v" ] || die "origin/main version $merged_v is not $v; nothing tagged"
git -C "$wt" tag -a "v$v" -m "ViBoard $v" origin/main || die "tag failed"
git -C "$wt" push origin "v$v" || die "tag push failed"

# l. Cleanup runs from the EXIT trap.
log "released v$v (omp $npm_v) at $(git -C "$wt" rev-parse origin/main)"
