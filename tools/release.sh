#!/usr/bin/env bash
# Release ViBoard after a host-pin bump: advance the package version, the
# marketplace catalog, the README fallback tag and the AGENTS release anchors
# together, gate the edited tree, publish through a PR squashed by the merge
# queue, and tag the squashed origin/main commit. Repairs a merged release
# that lost its tag; no-ops when the tag exists. A bare run or --dry-run
# rehearses in a throwaway worktree: edits, gates, prints the diff, publishes
# nothing.
set -euo pipefail

REPO=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
RELEASE=0
STATE=0
case "${1:-}" in
  --release) RELEASE=1 ;;
  --state) STATE=1 ;;
  --dry-run | "") ;;
  *) echo "usage: $0 [--release|--dry-run|--state]" >&2; exit 2 ;;
esac

log() { printf '%s release: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "error: $*"; exit 1; }
semver='^[0-9]+\.[0-9]+\.[0-9]+$'

git -C "$REPO" fetch --quiet --prune origin main || die "fetch failed"
base=$(git -C "$REPO" rev-parse refs/remotes/origin/main) || die "cannot resolve origin/main"
pkg=$(git -C "$REPO" show "$base":package.json) || die "cannot read package.json at origin/main"
v=$(jq -r .version <<<"$pkg")
[[ $v =~ $semver ]] || die "origin/main version '$v' is not X.Y.Z"
mapfile -t pins < <(jq -r '.devDependencies | to_entries[]
  | select(.key | startswith("@oh-my-pi/")) | .value' <<<"$pkg")
[ "${#pins[@]}" -eq 4 ] || die "expected four @oh-my-pi pins, found ${#pins[@]}"
[ "$(printf '%s\n' "${pins[@]}" | sort -u | wc -l)" -eq 1 ] \
  || die "the pins disagree: ${pins[*]}"
pin=${pins[0]}
[[ $pin =~ $semver ]] || die "pin '$pin' is not X.Y.Z"

catalog=$(git -C "$REPO" show "$base":.omp-plugin/marketplace.json) || die "cannot read catalog"
cat_v=$(jq -r '.plugins[0].version' <<<"$catalog")
cat_ref=$(jq -r '.plugins[0].source.ref' <<<"$catalog")
agents_pin=$(git -C "$REPO" show "$base":AGENTS.md \
  | sed -n 's/^- Current pin state: all four host packages pinned `\([0-9][0-9.]*\)`.*/\1/p' | head -1)
[ -n "$agents_pin" ] || die "AGENTS pin line not found"
tagged=$(git -C "$REPO" ls-remote --tags origin "refs/tags/v$v") || die "ls-remote tags failed"

# a. The pins are already anchored in the release state: done, repair the tag
# a merged release left off, or no-op while the catalog lags main between
# releases (the catalog intentionally pins the last release). A catalog whose
# ref disagrees with its own version, or that runs ahead of main, is a
# hand-made inconsistency.
if [ "$pin" = "$agents_pin" ]; then
  if [ "$cat_ref" != "v$cat_v" ] \
    || [ "$(printf '%s\n%s\n' "$cat_v" "$v" | sort -V | tail -1)" != "$v" ]; then
    die "inconsistent: main is $v but the catalog is $cat_v/$cat_ref"
  fi
  if [ "$cat_v" != "$v" ]; then
    log "done: main $v is ahead of the catalog $cat_v; no release due"
    [ "$STATE" = 1 ] && echo done
    exit 0
  fi
  if [ -n "$tagged" ]; then
    log "done: v$v is tagged"
    [ "$STATE" = 1 ] && echo done
    exit 0
  fi
  if [ "$STATE" = 1 ]; then
    echo repair
    exit 0
  fi
  if [ "$RELEASE" = 0 ]; then
    log "rehearsal: would tag v$v at $base"
    exit 0
  fi
  git -C "$REPO" tag -a "v$v" -m "ViBoard $v" "$base" || die "tag failed"
  git -C "$REPO" push origin "v$v" || die "tag push failed"
  log "repaired the missing tag v$v at $base"
  exit 0
fi

# b. Choreograph: merged pins are ahead of the release anchors.
open=$(git -C "$REPO" ls-remote --heads origin 'refs/heads/release/*') \
  || die "ls-remote branches failed"
if [ -n "$open" ]; then
  log "a release PR is open; skipping"
  [ "$STATE" = 1 ] && echo done
  exit 0
fi
if [ "$STATE" = 1 ]; then
  echo choreograph
  exit 0
fi

next=$(awk -F. '{print $1"."$2"."$3+1}' <<<"$v")
[[ $next =~ $semver ]] || die "next version '$next' is not X.Y.Z"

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
tmp=$(mktemp -d "$HOME/.cache/omp-viboard-release.XXXXXX")
wt="$tmp/wt"
git -C "$REPO" worktree add --quiet --detach "$wt" "$base" || die "worktree add failed"
log "main $v with pins $pin; releasing $next in $wt"

# The pins may move while the PR waits; always read them from the tree.
rewrite() {
  pin=$(jq -r '[.devDependencies | to_entries[]
    | select(.key | startswith("@oh-my-pi/")) | .value] | unique | .[0]' "$wt/package.json")
  [[ $pin =~ $semver ]] || die "worktree pin '$pin' is not X.Y.Z"

  sed -i -E "0,/\"version\": \"[0-9]+\.[0-9]+\.[0-9]+\"/s//\"version\": \"$next\"/" \
    "$wt/package.json"
  jq -e --arg v "$next" '.version == $v' "$wt/package.json" >/dev/null \
    || die "package version did not update"

  jq --arg v "$next" --arg ref "v$next" \
    '.plugins[0].version = $v | .plugins[0].source.ref = $ref' \
    "$wt/.omp-plugin/marketplace.json" > "$tmp/marketplace.json"
  mv "$tmp/marketplace.json" "$wt/.omp-plugin/marketplace.json"
  jq -e --arg v "$next" --arg ref "v$next" \
    '.plugins[0].version == $v and .plugins[0].source.ref == $ref' \
    "$wt/.omp-plugin/marketplace.json" >/dev/null || die "catalog did not update"

  # The installed URL may use either the old `viboard` name (which GitHub
  # redirects) or `omp-viboard`; the fallback tag must exist exactly once.
  readme_ref='(omp-)?viboard\.git#v[0-9]+\.[0-9]+\.[0-9]+'
  [ "$(grep -cE "$readme_ref" "$wt/README.md")" -eq 1 ] \
    || die "README fallback tag not found exactly once"
  sed -i -E "s|((omp-)?viboard\.git#)v[0-9]+\.[0-9]+\.[0-9]+|\1v$next|" "$wt/README.md"
  grep -qE "(omp-)?viboard\.git#v$next" "$wt/README.md" \
    || die "README fallback tag did not update"

  awk -v v="$pin" -v n="$next" '
    /^- Current pin state:/ {
      print "- Current pin state: all four host packages pinned `" v "` (newest upstream omp). Pins are exact,"
      print "  never caret ranges."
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
  grep -q "^- Current pin state: all four host packages pinned \`$pin\`" "$wt/AGENTS.md" \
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
}

gate() {
  ( cd "$wt" && bun install --frozen-lockfile && bun run check ) \
    || die "gate failed in the release worktree; nothing pushed"
}

rewrite
changed=$(git -C "$wt" diff --name-only | LC_ALL=C sort | tr '\n' ' ')
[ "$changed" = ".omp-plugin/marketplace.json AGENTS.md README.md package.json " ] \
  || die "unexpected changed files: $changed"
gate

if [ "$RELEASE" = 0 ]; then
  log "rehearsal: proposed release v$next (pins $pin)"
  git -C "$wt" --no-pager diff --stat
  git -C "$wt" --no-pager diff
  log "rehearsal: nothing committed, opened, tagged or pushed; rerun with --release"
  exit 0
fi

# c. Publish through a PR. The branch starts empty so the PR exists before the
# release commit lands: a token-created PR does not start checks, but the
# follow-up push from the deploy key does, and the queue squashes the series.
branch="release/v$next"
git -C "$wt" switch -c "$branch" || die "branch create failed"
git -C "$wt" commit --quiet --allow-empty -m "Start $branch"
git -C "$wt" push -u origin "$branch" || die "branch push failed"

origin_url=$(git -C "$wt" config --get remote.origin.url || true)
case "$origin_url" in
  *github.com*) ;;
  *) die "origin is not a GitHub URL: $origin_url" ;;
esac
slug=${origin_url#*github.com/}
slug=${slug%.git}
slug=${slug#:}
slug=${slug#/}

subject="Release $next for omp $pin"
pr_url=$(gh -R "$slug" pr create --base main --head "$branch" --title "$subject" \
  --body "Automated release choreography from tools/release.sh.") || die "PR create failed"
pr=${pr_url##*/}

git -C "$wt" add package.json README.md AGENTS.md .omp-plugin/marketplace.json
git -C "$wt" commit --quiet -F - <<EOF
Release $next for omp $pin

The host pins on main moved to $pin; this release advances the package
version, the marketplace catalog, the README fallback tag and the AGENTS
release anchors together. The gate ran green on the edited tree in a
throwaway worktree of origin/main. The tag names the squashed merge, not
the branch.
EOF
git -C "$wt" push origin "$branch" || die "release push failed"
gh -R "$slug" pr merge "$pr" --auto --squash || die "auto-merge not enabled"

# d. Bounded wait for the queue. Never tag a commit that is not on
# origin/main; a red check reaps the PR, and the next run starts over.
deadline=$((SECONDS + 1200))
while :; do
  state=$(gh -R "$slug" pr view "$pr" --json state -q .state) \
    || die "PR state read failed"
  [ "$state" = MERGED ] && break
  [ "$state" = CLOSED ] && die "PR $pr was closed without merging; nothing tagged"
  if [ "$(gh -R "$slug" pr view "$pr" --json mergeStateStatus -q .mergeStateStatus)" = DIRTY ]; then
    log "PR $pr is out of date; rebasing"
    git -C "$wt" fetch --quiet origin main || die "fetch failed before rebase"
    new_v=$(git -C "$wt" show origin/main:package.json | jq -r .version)
    [ "$new_v" = "$v" ] || die "origin/main moved to $new_v; left PR $pr open"
    if git -C "$wt" pull --rebase --quiet origin main; then
      rewrite
      gate
      git -C "$wt" add -A
      git -C "$wt" commit --quiet --amend --no-edit
      git -C "$wt" push --force-with-lease origin "$branch" || die "re-push failed"
    else
      git -C "$wt" rebase --abort >/dev/null 2>&1 || true
      die "rebase conflicted on PR $pr; left open"
    fi
  fi
  if [ $SECONDS -ge $deadline ]; then
    die "queue did not merge $pr within 20m; PR left queued, nothing tagged"
  fi
  sleep 20
done

git -C "$wt" fetch --quiet origin main || die "fetch failed before tag"
merged_v=$(git -C "$wt" show origin/main:package.json | jq -r .version)
[ "$merged_v" = "$next" ] || die "origin/main version $merged_v is not $next; nothing tagged"
git -C "$wt" tag -a "v$next" -m "ViBoard $next" origin/main || die "tag failed"
git -C "$wt" push origin "v$next" || die "tag push failed"
log "released v$next (pins $pin) at $(git -C "$wt" rev-parse origin/main)"
