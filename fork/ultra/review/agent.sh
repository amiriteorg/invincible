#!/usr/bin/env bash
# agent.sh: Invincible-Agent built into the App Review zone at vars.sh's IA_COMMIT, as the zone's user, for the review
# zone's launcher (extras.sh) to run. As root on Ultra, after setup.sh made the zone: `bash fork/ultra/review/agent.sh`.
#
# As fork/baseline/zone.sh's agent step does it: a clone of the repository at that commit, its packages installed with their
# scripts off, built, packed, and installed from the pack into a folder of its own (~/.local/lib/agents/invincible-agent-
# <12 hex>-review), its packages' signatures checked, the commit in COMMIT, and its --version run once. The new copy is made
# and checked beside the live one, which goes only then, by renames: a build that fails leaves the agent that works. Copies
# of other commits stay, since the launcher names one of them till extras.sh, run next, names this one and removes them. The
# build folder, which holds the agent's whole source and history, goes however this ends, and so does a half-made copy. It
# needs the zone's egress (GitHub and npm). Nothing of root's runs the agent's code: everything here is the zone's user's.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=fork/ultra/review/vars.sh
. "$HERE/vars.sh"
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
id "$REVIEW_USER" > /dev/null 2>&1 || { echo "no $REVIEW_USER: setup.sh first (README.md)" >&2; exit 1; }
[ -x "$REVIEW_BASE/node/bin/node" ] || { echo "no Node at $REVIEW_BASE/node: setup.sh first" >&2; exit 1; }
[[ $IA_COMMIT =~ ^[0-9a-f]{40}$ ]] || { echo "vars.sh's IA_COMMIT isn't a commit" >&2; exit 1; }

build="$REVIEW_HOME/.cache/invincible-agent/build-${IA_COMMIT:0:12}-review"
dir="$REVIEW_HOME/.local/lib/agents/invincible-agent-${IA_COMMIT:0:12}-review"
as_zone sh -euc '
  build=$1 dir=$2 commit=$3 repo=$4 next=$2.next
  trap '"'"'rm -rf "$build" "$next"'"'"' EXIT
  rm -rf "$build" "$next"
  git clone --quiet "$repo" "$build/src"
  git -C "$build/src" -c advice.detachedHead=false checkout --quiet "$commit"
  [ "$(git -C "$build/src" rev-parse HEAD)" = "$commit" ]
  export npm_config_cache="$build/npm"
  cd "$build/src"
  npm ci --ignore-scripts --no-audit --no-fund
  npm run build
  npm pack --silent --ignore-scripts --pack-destination "$build" > /dev/null
  set -- "$build"/invincible-agent-*.tgz
  mkdir -p "$next"
  cd "$next"
  printf "{\"private\":true,\"dependencies\":{\"invincible-agent\":\"file:%s\"}}\n" "$1" > package.json
  npm install --ignore-scripts --no-audit --no-fund
  npm audit signatures
  printf "%s\n" "$commit" > COMMIT
  node "$next/node_modules/invincible-agent/dist/cli.js" --version
  # Made and checked: the live copy of this commit goes now, by renames. Copies of other commits stay for extras.sh.
  cd /
  rm -rf "$dir.old"
  if [ -e "$dir" ]; then mv "$dir" "$dir.old"; fi
  mv "$next" "$dir"
  rm -rf "$dir.old"
  node "$dir/node_modules/invincible-agent/dist/cli.js" --version
' agent "$build" "$dir" "$IA_COMMIT" "$IA_REPO"
echo "installed $dir; next: meter.sh (README.md)"
