#!/usr/bin/env bash
# zone.sh <step>: the baseline's root steps on Ultra (fork/baseline/README.md), each read before it runs, as root, from a
# root-owned copy of the reviewed commit's fork/. The test zone is inv2t on 7491: no public address, no Tailscale change, no
# pairing, nothing of inv2a's, not in /etc/invz-deploy.zones, its four timers off.
#   setup              the zone, by fork/ultra/setup.sh, and its timers off at once; the release comes next, from the
#                      workstation, as any zone's first does (fork/release-ultra.sh)
#   agent <commit>     Invincible-Agent at that commit, built and installed as the zone's user, as fork/ultra/agents-update.mjs
#                      installs an agent (a folder of its own, scripts off, signatures checked, --version); no link on the
#                      zone's PATH, and its build folder (the whole source, every later fix) leaves the zone
#   harnesses          the CLIs a comparison runs headless (run.mjs pins: the TB2 rig's), each installed as agent does
#   key <file>         the DeepSeek key, from a root-only file, where only the zone's unit reads it (a credential)
#   walls [--harness <name>]  the zone's instance and full access, its credential, and the host's newer copies of the fork
#                      hidden from it (and the installed agent, for a Claude Code or OpenCode batch); the forges by name
#                      through the baseline filter, and GitHub's addresses only through it; checked from inside the zone's
#                      own mount namespace, and each client's reach from the zone and a task's unit
#   run [--out <dir>] [--tasks a,b] [--harness <name>]  the runner as the transient unit invz-baseline (journalctl -u
#                      invz-baseline -f); --out goes on in a run's folder, its recorded tasks skipped; --harness wrangler
#                      (the default), invincible-agent, claude-code or opencode
#   teardown           the runner and the zone stopped and their units disabled; the baseline's drop-ins, key, tables,
#                      filter and resolver gone; the zone's unit files, user and home stay (purge); the results kept
#   purge              after teardown: the zone's unit files, user, home and folders, and root's caches; the results kept
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
FORK=$(cd "$HERE/.." && pwd)
export INVAPP_ZONE=inv2t INVAPP_PORT=7491
# shellcheck source=fork/ultra/zone.sh
. "$FORK/ultra/zone.sh"
WORK=/var/lib/invz-baseline
LIB=/usr/local/lib/invz-baseline
DROPIN_DIR=/etc/systemd/system/$ZONE_UNIT.d
KEY=$ZONE_ETC/baseline/deepseek.key
LAUNCHER=$ZONE_ETC/baseline-agent.sh
# What walls checked last, written once every check passed: run starts only on the drop-in, launcher, release and agent
# it names.
WALLS_OK=$ZONE_ETC/baseline/walls.ok
# Written last by a teardown that stopped everything; purge removes nothing without it.
TEARDOWN_OK=$WORK/teardown.ok
# slice_cgroup <a-b-c.slice>: its cgroup path, as systemd nests a slice under one per dash of its name.
slice_cgroup() {
  local name=${1%.slice} part path="" prefix=""
  for part in ${name//-/ }; do
    prefix=${prefix:+$prefix-}$part
    path=${path:+$path/}$prefix.slice
  done
  printf '%s\n' "$path"
}
# One step at a time, the runner's whole run among them: its unit holds this lock for as long as it runs.
LOCK=/run/invz-baseline.lock
# The slice a headless task's unit runs in (fork/baseline/run.mjs SLICE), and its cgroup: the baseline's own table marks
# its loopback connections and lets them land on its own listeners alone. There before the zone starts, which loads it.
SLICE=invz-$INVAPP_ZONE-baseline.slice
SLICE_CGROUP=$(slice_cgroup "$SLICE")
# The baseline's own nft table: where the zone's agents run, what the zone's egress table doesn't wall by cgroup. It names the
# tasks' slice's cgroup, so the zone's unit loads it as it starts, with the loopback rule; an egress reload leaves it.
WALLED_RULE=$ZONE_ETC/baseline/walled.nft
WALLED_TABLE=invz_${INVAPP_ZONE}_baseline
# The metering proxy a team batch's arms reach (fork/baseline/meter.mjs): its loopback port, and the slice its unit runs in
# (fork/baseline/meter-route.sh): a slice's cgroup outlives the proxy's restarts, its unit's doesn't, and nft resolves a
# cgroup when the rule loads.
METER_PORT=38787
METER_SLICE=invz-meter-proxy.slice
METER_CGROUP=$(slice_cgroup "$METER_SLICE")
METER_RULE=$ZONE_ETC/baseline/meter.nft
# The proxy's invincible-agent commit, as its install wrote it: what a team or rival batch's folder names as its meter.
METER_COMMIT_FILE=/opt/invmeter/COMMIT
# The invincible-agent arms A to C run (TEAM-BENCH.md, "The arms"): the TB2 head-to-head's and SWE-bench's commit.
TEAM_AGENT=6a2a2a56407b60ca658852f71545728c0f148fcb
# The hide (fork/baseline/hide/): its wrappers, first on a team arm's PATH, in a folder the zone reads (beside the
# launcher; baseline/ is root's alone), what they hide, and what walls' check found of it.
HIDE_DIR=$ZONE_ETC/baseline-hide
# The pair sits off the zone's home: Landlock covers a folder's tree, so no folder on the way to them gets a right, and a
# home on the way would leave tools unable to write in it (git's lock and rename, ~/.cache/<tool>, pip --user).
HIDDEN=$ZONE_BASE/hidden
HIDE_AGENTS=$HIDDEN/agents
HIDE_CACHE=$HIDDEN/cache
HIDE_STATE=$ZONE_ETC/baseline/hide.state
# What walls runs in the zone's mount namespace, as its user (fork/baseline/probe.sh, the runner's too).
PROBE=$(cat "$HERE/probe.sh")
# The baseline's filter (fork/baseline/filter; README, "No fix in reach"): nginx on a Docker network of its own, which the
# zone's hosts file sends the forges' names to. Its address is the one private address the zone reaches, and GitHub's
# published addresses the zone's cgroups reach only through it. run.mjs's FILTER has the same.
FILTER=invz-$INVAPP_ZONE-filter
FILTER_NET=invz-$INVAPP_ZONE-filter-net
FILTER_SUBNET=172.31.243.0/24
FILTER_IP=172.31.243.2
# The TB2 rig's nginx, by its digest: one a prune took comes back the same.
FILTER_IMAGE=nginx:1.30.6-alpine@sha256:901e593c95dc85f5a729f5765516321366ef4ac401821431d408897e95287d0a
FILTER_DIR=$ZONE_ETC/baseline/filter
# The label a container or network of the baseline's carries (invz.baseline): the zone's name; a trial gives its own.
BASELINE_LABEL=$INVAPP_ZONE
# DNS-over-HTTPS by the big resolvers' well-known addresses (Cloudflare, Google, Quad9, OpenDNS): no name of theirs to go
# through the filter, so refused to the zone by address. Others' are the README's residual.
DOH_ADDRESSES="1.1.1.1 1.0.0.1 8.8.8.8 8.8.4.4 9.9.9.9 149.112.112.112 208.67.222.222 208.67.220.220 2606:4700:4700::1111"
DOH_ADDRESSES+=" 2606:4700:4700::1001 2001:4860:4860::8888 2001:4860:4860::8844 2620:fe::fe 2620:fe::9 2620:119:35::35"
DOH_ADDRESSES+=" 2620:119:53::53"
# The baseline's resolver (filter/Corefile): CoreDNS beside the filter, the zone's one DNS server. A name the filter takes it
# answers with the filter's address and nothing else, no IPv6 address to go around the filter by; any other name it asks of
# Docker's DNS. run.mjs's FILTER has the same.
RESOLVER=invz-$INVAPP_ZONE-resolver
RESOLVER_IP=172.31.243.3
RESOLVER_IMAGE=coredns/coredns:1.15.0@sha256:0a9d8c8ddf34347eb59aad9a8784f0710de88d6d112726d11d271f9bc6daca26
# The zone's unit's cgroup, as the baseline's own table names it.
ZONE_CGROUP=system.slice/$ZONE_UNIT
# The filter's part of the zone's egress table, put in by its egress unit each time that loads the table.
EGRESS_RULE=$ZONE_ETC/baseline/egress.nft
EGRESS_DROPIN_DIR=/etc/systemd/system/invz-$INVAPP_ZONE-egress.service.d
# The system's CA bundle, which the zone's units see with the filter's CA in it.
CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt
quiet() { if pgrep -x Runner.Worker > /dev/null; then echo "a CI job runs: again in a quiet window" >&2; exit 1; fi; }
# As the zone's user, outside its walls: git's and npm's config files are left out, since the zone's agents write its
# home, and a ~/.gitconfig (an upload-pack hook) or ~/.npmrc of theirs would run their code here.
as_zone() {
  (cd / && runuser -u "$ZONE_USER" -- env -i HOME="/home/$ZONE_USER" USER="$ZONE_USER" LANG=C.UTF-8 \
    PATH="$ZONE_BASE/node/bin:/usr/bin:/bin" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    npm_config_userconfig=/dev/null "$@") 8>&-
}
# The one installed baseline agent, as "<folder> <commit>": exactly one folder invincible-agent-<12 hex>-baseline, its COMMIT
# a full commit beginning with those 12, listed and read as the zone's user (root never follows the zone's paths). Anything
# else is refused, so the path is fixed text and hex alone wherever it goes.
agent_dir() {
  local agents=${1:-$HIDE_AGENTS} found prefix commit
  found=$(as_zone find "$agents" -mindepth 1 -maxdepth 1 -name 'invincible-agent-*-baseline' 2> /dev/null) || true
  if [ "$(grep -c . <<< "$found")" != 1 ] || [[ ! $found =~ ^$agents/invincible-agent-([0-9a-f]{12})-baseline$ ]]; then
    echo "not one installed agent named invincible-agent-<12 hex>-baseline in $agents: ${found:-none}" >&2
    return 1
  fi
  prefix=${BASH_REMATCH[1]}
  commit=$(as_zone cat "$found/COMMIT" 2> /dev/null) || true
  if [[ ! $commit =~ ^[0-9a-f]{40}$ ]] || [ "${commit:0:12}" != "$prefix" ]; then
    echo "$found/COMMIT doesn't name the commit its folder does" >&2
    return 1
  fi
  printf '%s %s\n' "$found" "$commit"
}

# The launcher, fork/baseline/agent.sh with the zone and the agent's folder in: put in as text, never read as a program.
# render_launcher <agent> [<budget>]: with the team's run budget, fork/baseline/agent-team.sh instead: through the
# metering proxy with the run's token, that budget a session and T (90 minutes) a prompt (TEAM-BENCH.md, "The bounds").
render_launcher() {
  local template
  if [ -n "${2:-}" ]; then
    template=$(< "$HERE/agent-team.sh")
    template=${template//@BUDGET@/"$2"}
  else
    template=$(< "$HERE/agent.sh")
  fi
  template=${template//@ZONE@/"$INVAPP_ZONE"}
  template=${template//@AGENT@/"$1"}
  printf '%s\n' "$template"
}

# The team's run budget, or exit 1: X, from $1.50 to $5 (TEAM-BENCH.md), in dollars and cents as the launcher passes it.
team_budget() {
  local cents
  if [[ ${1:-} =~ ^([0-9])(\.([0-9]{1,2}))?$ ]]; then
    cents=${BASH_REMATCH[3]:-0}0
    cents=$((10#${BASH_REMATCH[1]} * 100 + 10#${cents:0:2}))
    [ "$cents" -ge 150 ] && [ "$cents" -le 500 ] && return 0
  fi
  echo "--budget: the team's run budget, from 1.50 to 5 dollars, not '${1:-}'" >&2
  return 1
}

# The fork's commands root installed (fork/ultra/setup.sh): each invz- file of <folder>, one a line.
fork_commands() {
  local path
  for path in "$1"/invz-*; do
    if [ -f "$path" ]; then printf '%s\n' "$path"; fi
  done
}

# The lock, or exit: lock [<seconds to wait>]. A step, or the runner, that holds it is waited for that long, else refused.
# It is held on fd 8, which nothing started as the zone's user gets (8>&-): a process of theirs that outlived the step
# would hold it still.
lock() {
  exec 8>> "$LOCK"
  chmod 600 "$LOCK"
  flock -w "${1:-0}" 8 || { echo "another zone.sh step, or the runner, holds $LOCK" >&2; exit 1; }
}

# The installed agent's files' hash, read as the zone's user by the runner's own code, so walls and the runner agree.
agent_hash() {
  "$ZONE_BASE/node/bin/node" "$HERE/run.mjs" tree-hash "$1" --node "$ZONE_BASE/node/bin" 8>&-
}

# The zone's loopback mark (setup.sh's, 0x7a and its uid), from its one loopback rule in its loopback.nft: refused where that
# rule isn't there just once. zone_mark <the zone's loopback.nft>
zone_mark() {
  local own="socket cgroupv2 level 2 \"system.slice/$ZONE_UNIT\" accept" found
  found=$(grep -F -- "$own" "$1" 2> /dev/null) || true
  if [ "$(grep -c . <<< "$found")" != 1 ] || [[ ! $found =~ ^[[:space:]]*iifname\ \"lo\"\ ct\ mark\ (0x7a[0-9a-f]{6})\ ct\ state\ new\ $own$ ]]; then
    echo "not the zone's one loopback rule in $1" >&2
    return 1
  fi
  printf '%s\n' "${BASH_REMATCH[1]}"
}

# The tasks' own loopback mark: the zone's with 0x7b for its 0x7a, no other zone's. task_mark <the zone's mark>
task_mark() {
  [[ ${1:-} =~ ^0x7a([0-9a-f]{6})$ ]] || { echo "not a zone's loopback mark: ${1:-none}" >&2; return 1; }
  printf '0x7b%s\n' "${BASH_REMATCH[1]}"
}

# The baseline's own table (walled_rule <the zone unit's cgroup> <the tasks' slice's cgroup> <the tasks' mark> <GitHub's
# ranges, published_ranges's file>): where the zone's agents run, GitHub's addresses and the DoH resolvers' refused at once,
# DNS only through the resolver, the host's stub included; its tasks' units never on the zone's own port,
# its server's API; and their loopback connections marked their own (after the zone's egress marks them the zone's), each
# landing on a listener of theirs alone, never the zone unit's or anyone else's. Each rule's comment is how the runner
# finds it in the live table (run.mjs rulesMissing).
walled_rule() {
  local zone=$1 tasks=$2 mark=$3 ranges=$4 where cgroup match net v4=() v6=()
  [[ $mark =~ ^0x7b[0-9a-f]{6}$ ]] || { echo "not the tasks' mark: $mark" >&2; return 1; }
  [ -s "$ranges" ] || { echo "no GitHub ranges in $ranges: walls reads them first" >&2; return 1; }
  # shellcheck disable=SC2013 # one network a line, no spaces: zone.sh published_ranges's own
  for net in $(cat "$ranges") $DOH_ADDRESSES; do
    if [[ $net == *:* ]]; then v6+=("$net"); else v4+=("$net"); fi
  done
  printf '# fork/baseline/zone.sh walls: the baseline'"'"'s own table, where the zone'"'"'s agents run.\n'
  printf 'table inet %s\ndelete table inet %s\ntable inet %s {\n' "$WALLED_TABLE" "$WALLED_TABLE" "$WALLED_TABLE"
  printf '  set denied4 {\n    type ipv4_addr\n    flags interval\n    auto-merge\n    elements = { %s }\n  }\n' \
    "$(printf '%s, ' "${v4[@]}" | sed 's/, $//')"
  printf '  set denied6 {\n    type ipv6_addr\n    flags interval\n    auto-merge\n    elements = { %s }\n  }\n' \
    "$(printf '%s, ' "${v6[@]}" | sed 's/, $//')"
  printf '  chain out {\n    type filter hook output priority 0; policy accept;\n'
  # Refused at once, before any accept: IPAddressDeny only drops them, and a dial would wait out its timeout.
  for where in zone tasks; do
    if [ "$where" = zone ]; then cgroup=$zone; else cgroup=$tasks; fi
    match=$(printf 'socket cgroupv2 level %s "%s"' "$(awk -F/ '{print NF}' <<< "$cgroup")" "$cgroup")
    printf '    %s ip daddr @denied4 meta l4proto tcp counter reject with tcp reset comment "%s: GitHub and DoH addresses, TCP"\n' "$match" "$where"
    printf '    %s ip daddr @denied4 counter reject with icmpx admin-prohibited comment "%s: GitHub and DoH addresses"\n' "$match" "$where"
    printf '    %s ip6 daddr @denied6 meta l4proto tcp counter reject with tcp reset comment "%s: GitHub and DoH IPv6 addresses, TCP"\n' "$match" "$where"
    printf '    %s ip6 daddr @denied6 counter reject with icmpx admin-prohibited comment "%s: GitHub and DoH IPv6 addresses"\n' "$match" "$where"
  done
  for where in zone tasks; do
    if [ "$where" = zone ]; then cgroup=$zone; else cgroup=$tasks; fi
    match=$(printf 'socket cgroupv2 level %s "%s"' "$(awk -F/ '{print NF}' <<< "$cgroup")" "$cgroup")
    printf '    %s ip daddr %s meta l4proto { tcp, udp } th dport 53 accept comment "%s: the resolver"\n' "$match" "$RESOLVER_IP" "$where"
    printf '    %s meta l4proto { tcp, udp } th dport { 53, 853 } reject comment "%s: no other DNS"\n' "$match" "$where"
  done
  printf '    %s oifname "lo" tcp dport %s reject with tcp reset comment "tasks: not the zone port"\n' "$match" "$INVAPP_PORT"
  # Chains by names nft has no word for: `mark` is one of its own, and a table naming it doesn't parse.
  printf '  }\n  chain taskmark {\n    type filter hook output priority 10; policy accept;\n'
  printf '    %s oifname "lo" tcp dport 32768-60999 ct state new ct mark set %s comment "tasks: their own mark"\n' "$match" "$mark"
  printf '  }\n  chain taskin {\n    type filter hook input priority 0; policy accept;\n'
  printf '    iifname "lo" ct mark %s ct state new %s accept comment "tasks: their own listeners"\n' "$mark" "$match"
  # A team batch's rivals reach the metering proxy: its port, in its slice alone.
  [ "${WALLS_HARNESS:-}" != team ] || printf '    iifname "lo" ct mark %s ct state new %s comment "tasks: the metering proxy"\n' \
    "$mark" "$(meter_match)"
  printf '    iifname "lo" ct mark %s ct state new reject with tcp reset comment "tasks: no other listener"\n' "$mark"
  printf '  }\n}\n'
}

# The metering proxy's listener as a match: its slice, its port; the level is the path's depth.
meter_match() {
  printf 'socket cgroupv2 level %s "%s" tcp dport %s accept' "$(awk -F/ '{print NF}' <<< "$METER_CGROUP")" "$METER_CGROUP" \
    "$METER_PORT"
}

# The zone's own loopback chain (fork/ultra/invz-loopback.nft, loaded anew at each start of the zone's unit) admits the
# metering proxy for a team batch's agents: inserted first, by the team drop-in's ExecStartPre after the zone's own load.
# meter_rule <the zone's mark>
meter_rule() {
  [[ $1 =~ ^0x7a[0-9a-f]{6}$ ]] || { echo "not the zone's mark: $1" >&2; return 1; }
  printf '# fork/baseline/zone.sh walls: the team'"'"'s agents reach the metering proxy, in its slice alone.\n'
  printf 'insert rule inet invz_%s_lo in iifname "lo" ct mark %s ct state new %s comment "zone: the metering proxy"\n' \
    "$INVAPP_ZONE" "$1" "$(meter_match)"
}

# Whether a harness's batch runs with the installed agent hidden from the zone's unit too: Claude Code's and OpenCode's,
# whose units would otherwise see it through a process of the zone's (/proc/<pid>/root). yes or no.
agent_hidden() {
  case "$1" in claude-code | opencode) echo yes ;; *) echo no ;; esac
}

# Whether a path is there: one in the zone's home looked for as its user (root never follows the zone's paths), root's own
# by root.
there() {
  case "$1" in "/home/$ZONE_USER"/*) as_zone test -e "$1" ;; *) [ -e "$1" ] ;; esac
}

# Whether a command's whole output holds a text: 0 it does, 1 it doesn't, 2 the command failed. Read whole first: under
# pipefail, `command | grep -q` fails where grep stops at the text and the command, writing on, dies of SIGPIPE.
holds() {
  local said
  said=$("${@:2}") || return 2
  grep -qF -- "$1" <<< "$said"
}

# The zone's microVM socket off (setup.sh installs it, not enabled): a VM of its agents runs past every wall here.
vm_off() {
  local unit="invz-$INVAPP_ZONE-vm.socket" state
  state=$(systemctl is-enabled "$unit" 2> /dev/null) || true
  case "$state" in "" | disabled | masked | masked-runtime | not-found) ;; *)
    echo "$unit is $state: systemctl disable --now $unit first" >&2
    return 1
    ;;
  esac
  state=$(systemctl is-active "$unit" 2> /dev/null) || true
  case "$state" in "" | inactive | failed) ;; *)
    echo "$unit is $state: systemctl disable --now $unit first" >&2
    return 1
    ;;
  esac
}

# The hosts the zone's hosts file sends to the filter (filter/hosts, or the file given): each a lower-case name, or refused.
filter_hosts() {
  local line
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%%#*}
    line=${line//[[:space:]]/}
    [ -n "$line" ] || continue
    [[ $line =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] \
      || { echo "filter/hosts: '$line' isn't a host's name" >&2; return 1; }
    printf '%s\n' "$line"
  done < "${1:-$HERE/filter/hosts}"
}

# The zone's hosts file: the host's own (localhost, its own name), less every name the filter takes, then those names at
# the filter's address. zone_hosts <the host's hosts file> [<the filter's hosts>]
zone_hosts() {
  local names host
  names=$(filter_hosts "${2:-}") || return 1
  awk -v names="$(tr '\n' ' ' <<< "$names")" '
    BEGIN { n = split(names, list, " "); for (i = 1; i <= n; i++) taken[list[i]] = 1 }
    /^[ \t]*(#|$)/ { print; next }
    {
      line = $0; sub(/[ \t]*#.*/, "", line)
      m = split(line, word, /[ \t]+/); kept = ""; left = 0
      for (i = 2; i <= m; i++) if (word[i] != "" && !(tolower(word[i]) in taken)) { kept = kept " " word[i]; left++ }
      if (left > 0) print word[1] kept
    }' "$1"
  printf '# fork/baseline/zone.sh walls: the forges, by these names, through the baseline filter\n'
  while IFS= read -r host; do printf '%s %s\n' "$FILTER_IP" "$host"; done <<< "$names"
}

# GitHub's published addresses (https://api.github.com/meta), the web's, the API's and git's: each network once, in order,
# or refused where one isn't a network or a kind is missing.
published_ranges() {
  python3 -I -c '
import ipaddress, json, sys
meta = json.load(open(sys.argv[1]))
seen = set()
for kind in ("web", "api", "git"):
    nets = meta.get(kind)
    if not isinstance(nets, list) or not nets:
        sys.exit(f"GitHub'"'"'s meta has no {kind} addresses")
    seen.update(ipaddress.ip_network(net, strict=True) for net in nets)
for net in sorted(seen, key=lambda net: (net.version, net)):
    print(net)
' "$1"
}

# The baseline's part of the zone's egress (fork/ultra/invz-egress.nft), put in after the table loads: the filter's and the
# resolver's addresses taken before the private networks' reject, and DNS past the host's stub refused to every process of
# the zone's user (the baseline's own table refuses the stub too where its agents run). Each rule by its comment.
egress_rule() {
  printf '# fork/baseline/zone.sh walls: the baseline filter and resolver in the zone egress table, each time it loads.\n'
  printf 'insert rule inet invz_%s confined ip daddr %s meta l4proto { tcp, udp } th dport 53 accept comment "baseline: the resolver"\n' \
    "$INVAPP_ZONE" "$RESOLVER_IP"
  printf 'insert rule inet invz_%s confined ip daddr %s tcp dport { 80, 443 } accept comment "baseline: the filter"\n' \
    "$INVAPP_ZONE" "$FILTER_IP"
  printf 'add rule inet invz_%s confined meta l4proto { tcp, udp } th dport { 53, 853 } reject comment "baseline: no DNS past the stub"\n' \
    "$INVAPP_ZONE"
}

# The resolver's hosts file: each name the filter takes, at the filter's address alone.
resolver_hosts() {
  local names host
  names=$(filter_hosts) || return 1
  printf '# fork/baseline/zone.sh walls: the names the baseline filter takes, at its address\n'
  while IFS= read -r host; do printf '%s %s\n' "$FILTER_IP" "$host"; done <<< "$names"
}

# The zone's resolv.conf: the resolver alone, no search domain.
zone_resolv() {
  printf '# fork/baseline/zone.sh walls: the baseline resolver alone (filter/Corefile)\nnameserver %s\n' "$RESOLVER_IP"
}

# The resolver's A records for a name, asked from the host; nothing where it doesn't answer.
resolver_answers() {
  "$ZONE_BASE/node/bin/node" -e '
const resolver = new (require("node:dns").promises.Resolver)({ timeout: 2000, tries: 1 });
resolver.setServers([process.argv[1]]);
resolver.resolve4(process.argv[2]).then((addresses) => console.log(addresses.join("\n")), () => {});
' "$RESOLVER_IP" "$1" 8>&-
}

# The filter's lines of the zone's drop-in, which task units copy: its hosts file, CA bundle and resolv.conf (the resolver
# alone) bound over the system's, the CA's variables for the clients that don't read the bundle, its and the resolver's
# addresses the private ones in reach, and GitHub's published addresses out of it. filter_dropin <GitHub's, one a line>
filter_dropin() {
  printf '# The forges by name through the baseline filter (fork/baseline/filter), its CA trusted by every client, and DNS\n'
  printf '# from its resolver alone: systemd-resolved'"'"'s own folder (its varlink socket, the stub file /etc/resolv.conf names)\n'
  printf '# an empty one holding the resolver'"'"'s as that stub file, where no rewrite of the host'"'"'s can undo it; D-Bus out of reach.\n'
  printf 'TemporaryFileSystem=/run/systemd/resolve:ro\n'
  printf 'BindReadOnlyPaths=%s:/etc/hosts %s:%s %s:/run/systemd/resolve/stub-resolv.conf\n' "$FILTER_DIR/hosts" \
    "$FILTER_DIR/ca-bundle.crt" "$CA_BUNDLE" "$FILTER_DIR/resolv.conf"
  printf 'InaccessiblePaths=-/run/dbus -/var/run/dbus\n'
  printf 'Environment=NODE_EXTRA_CA_CERTS=%s SSL_CERT_FILE=%s REQUESTS_CA_BUNDLE=%s\n' "$CA_BUNDLE" "$CA_BUNDLE" "$CA_BUNDLE"
  printf '# GitHub by its published addresses (api.github.com/meta, as walls read it): only through the filter. DNS-over-HTTPS\n'
  printf '# by the big resolvers'"'"' addresses: not at all.\n'
  printf 'IPAddressAllow=%s %s\n' "$FILTER_IP" "$RESOLVER_IP"
  printf 'IPAddressDeny=%s\n' "$(paste -sd ' ' "$1")"
  printf 'IPAddressDeny=%s\n' "$DOH_ADDRESSES"
}

# Whether every folder from the zone's home (or another folder) down to a path in it is a real one, no link among them,
# looked at as the zone's user: hiding a link would hide where it points and leave the path open. real_dirs <path> [<from>]
real_dirs() {
  local path=$1 home=${2:-/home/$ZONE_USER} part found segment segments=() expected=()
  case "$path" in "$home"/?*) ;; *) echo "$path isn't in $home" >&2; return 1 ;; esac
  part=$home
  IFS=/ read -r -a segments <<< "${path#"$home"/}"
  for segment in "${segments[@]}"; do
    part=$part/$segment
    expected+=("$part")
  done
  found=$(as_zone find "${expected[@]}" -maxdepth 0 -type d 2> /dev/null) || true
  [ "$found" = "$(printf '%s\n' "${expected[@]}")" ] \
    || { echo "$path isn't a real folder all the way from $home: a link on the way" >&2; return 1; }
}

# Whether the host's /etc/resolv.conf is systemd-resolved's stub file, which the zone's walls replace with the resolver's.
# stub_resolv [<resolv.conf> <the stub file>]
stub_resolv() {
  local at=${1:-/etc/resolv.conf} stub=${2:-/run/systemd/resolve/stub-resolv.conf}
  [ "$(readlink -f "$at")" = "$stub" ] \
    || { echo "$at isn't systemd-resolved's stub file ($stub): the walls bind the resolver's there" >&2; return 1; }
}

# The filter's CA and certificate, new at each walls: the CA signs a certificate naming each host the filter takes, and its
# key goes at once, so nothing else is ever signed with it; the zone's bundle is the system's with the CA in it.
filter_certs() {
  local hosts host san=""
  hosts=$(filter_hosts) || return 1
  install -d -m 700 "$FILTER_DIR"
  rm -f "$FILTER_DIR"/ca.key "$FILTER_DIR"/ca.crt "$FILTER_DIR"/ca.srl "$FILTER_DIR"/server.key "$FILTER_DIR"/server.crt \
    "$FILTER_DIR"/server.csr "$FILTER_DIR"/ca-bundle.crt
  while IFS= read -r host; do san+="DNS:$host,"; done <<< "$hosts"
  (
    umask 077
    openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj "/CN=baseline filter CA (one walls)" \
      -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
      -keyout "$FILTER_DIR/ca.key" -out "$FILTER_DIR/ca.crt" 2> /dev/null
    openssl req -newkey rsa:2048 -nodes -subj "/CN=baseline filter" \
      -keyout "$FILTER_DIR/server.key" -out "$FILTER_DIR/server.csr" 2> /dev/null
    openssl x509 -req -in "$FILTER_DIR/server.csr" -CA "$FILTER_DIR/ca.crt" -CAkey "$FILTER_DIR/ca.key" -CAcreateserial \
      -days 7 -out "$FILTER_DIR/server.crt" \
      -extfile <(printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "${san%,}") 2> /dev/null
  )
  rm -f "$FILTER_DIR/ca.key" "$FILTER_DIR/ca.srl" "$FILTER_DIR/server.csr"
  while IFS= read -r host; do
    holds 'does match' openssl x509 -in "$FILTER_DIR/server.crt" -noout -checkhost "$host" \
      || { echo "the filter's certificate doesn't name $host" >&2; return 1; }
  done <<< "$hosts"
  chmod 644 "$FILTER_DIR/ca.crt" "$FILTER_DIR/server.crt"
  cat "$CA_BUNDLE" "$FILTER_DIR/ca.crt" > "$FILTER_DIR/ca-bundle.crt"
  chmod 644 "$FILTER_DIR/ca-bundle.crt"
}

# Whether a container or network of this name is the baseline's own, by its label (invz.baseline, this zone): "ours",
# "none" where Docker says it has no such one (its own words, exit 1: not a shell's or a context's "not found"),
# "another's", which is never reused or removed, or "unknown (<what was said>)" where Docker doesn't answer so, refused
# as another's is. owned container|network <name>
owned() {
  local format='{{index .Labels "invz.baseline"}}' said status=0
  [ "$1" = network ] || format='{{index .Config.Labels "invz.baseline"}}'
  said=$(docker "$1" inspect -f "$format" "$2" 2>&1) || status=$?
  if [ "$status" = 0 ]; then
    if [ "$said" = "$BASELINE_LABEL" ]; then echo ours; else echo "another's"; fi
  elif [ "$status" = 1 ] && grep -qiE "^Error( response from daemon)?: (No such ($1|object): |$1 [^ ]+ not found)" <<< "$said"; then
    echo none
  else
    echo "unknown ($(head -1 <<< "$said"))"
    return 1
  fi
}

# The filter and its resolver, made anew at each walls: their network if a prune or a teardown took it, each container in
# place of the one before, their configs from the filter's folder; refused, with nothing changed, where a network or
# container of their names isn't the baseline's own. Nothing else of Docker's is named or looked at.
filter_up() {
  local name tries verdict
  verdict=$(owned network "$FILTER_NET") || true
  case "$verdict" in ours | none) ;; *)
    echo "the network $FILTER_NET is $verdict: nothing is changed" >&2
    return 1
    ;;
  esac
  for name in "$FILTER" "$RESOLVER"; do
    verdict=$(owned container "$name") || true
    case "$verdict" in ours | none) ;; *)
      echo "the container $name is $verdict: nothing is changed" >&2
      return 1
      ;;
    esac
  done
  # Called as `filter_up || exit 1`, it runs without errexit: each step that fails stops it here, so what's checked after
  # is what it made, not what was there before.
  install -m 644 "$HERE/filter/nginx.conf" "$FILTER_DIR/nginx.conf" \
    && install -m 644 "$HERE/filter/Corefile" "$FILTER_DIR/Corefile" \
    || { echo "the filter's configs couldn't be put in $FILTER_DIR" >&2; return 1; }
  [ "$(owned network "$FILTER_NET")" = ours ] \
    || docker network create --driver bridge --subnet "$FILTER_SUBNET" --label "invz.baseline=$BASELINE_LABEL" "$FILTER_NET" > /dev/null \
    || { echo "the network $FILTER_NET couldn't be made" >&2; return 1; }
  for name in "$FILTER" "$RESOLVER"; do
    [ "$(owned container "$name")" = none ] || docker rm -f "$name" > /dev/null \
      || { echo "the container $name couldn't be removed" >&2; return 1; }
  done
  # nginx's root read-only but its cache and pid; no capability but its master's, to bind its ports, start its workers as
  # its own user and give them its cache; no new privileges, few processes. Its egress is Docker's: no DOCKER-USER rule
  # walls it (README).
  docker run -d --name "$FILTER" --restart unless-stopped --network "$FILTER_NET" --ip "$FILTER_IP" \
    --label "invz.baseline=$BASELINE_LABEL" --cpus 1 --memory 256m --pids-limit 256 --read-only \
    --tmpfs /var/cache/nginx:rw,noexec,nosuid,size=64m --tmpfs /var/run:rw,noexec,nosuid,size=1m \
    --cap-drop ALL --cap-add NET_BIND_SERVICE --cap-add SETUID --cap-add SETGID --cap-add CHOWN \
    --security-opt no-new-privileges \
    -v "$FILTER_DIR/nginx.conf:/etc/nginx/nginx.conf:ro" -v "$FILTER_DIR/server.crt:/filter/server.crt:ro" \
    -v "$FILTER_DIR/server.key:/filter/server.key:ro" "$FILTER_IMAGE" > /dev/null \
    || { echo "the container $FILTER couldn't be started" >&2; return 1; }
  # The resolver runs as the image's own user, its root read-only, no capability but the one its binary holds (port 53,
  # which the sysctl opens to any user anyway, as no new privilege is taken), no new privileges, few processes.
  docker run -d --name "$RESOLVER" --restart unless-stopped --network "$FILTER_NET" --ip "$RESOLVER_IP" \
    --label "invz.baseline=$BASELINE_LABEL" --cpus 0.5 --memory 128m --pids-limit 256 --read-only \
    --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges \
    --sysctl net.ipv4.ip_unprivileged_port_start=0 \
    -v "$FILTER_DIR/Corefile:/resolver/Corefile:ro" -v "$FILTER_DIR/resolver-hosts:/resolver/hosts:ro" \
    "$RESOLVER_IMAGE" -conf /resolver/Corefile > /dev/null \
    || { echo "the container $RESOLVER couldn't be started" >&2; return 1; }
  for tries in $(seq 1 20); do
    docker exec "$FILTER" nginx -t > /dev/null 2>&1 && [ "$(resolver_answers github.com)" = "$FILTER_IP" ] && return 0
    sleep 1
  done
  echo "the filter or its resolver didn't start ($tries tries): docker logs $FILTER, docker logs $RESOLVER" >&2
  return 1
}

# The filter, its resolver and their network gone, each only where it's the baseline's own. Where one of their names is
# another's, or Docker doesn't answer, nothing is removed and it says so (1); so does a removal that fails: only what
# Docker says isn't there counts as gone.
filter_down() {
  local name verdict
  for name in "container $FILTER" "container $RESOLVER" "network $FILTER_NET"; do
    verdict=$(owned $name) || true
    case "$verdict" in ours | none) ;; *)
      echo "the ${name% *} ${name#* } is $verdict: it's left, and so is the rest" >&2
      return 1
      ;;
    esac
  done
  for name in "$FILTER" "$RESOLVER"; do
    [ "$(owned container "$name")" = none ] || docker rm -f "$name" > /dev/null \
      || { echo "the container $name couldn't be removed" >&2; return 1; }
  done
  [ "$(owned network "$FILTER_NET")" = none ] || docker network rm "$FILTER_NET" > /dev/null \
    || { echo "the network $FILTER_NET couldn't be removed" >&2; return 1; }
}

# The zone's live release, resolved, and checked to sit directly under $ZONE_BASE/releases (walls overlays releases/ with an
# empty tmpfs and binds only this folder back). current_release [<zone base>]
current_release() {
  local base release
  base=$(readlink -f "${1:-$ZONE_BASE}") || { echo "no release in ${1:-$ZONE_BASE}/current: fork/release-ultra.sh first" >&2; return 1; }
  release=$(readlink -f "$base/current") || release=""
  [ -f "$release/apps/server/dist/bin.mjs" ] || { echo "no release in ${1:-$ZONE_BASE}/current: fork/release-ultra.sh first" >&2; return 1; }
  case "${release#"$base/releases/"}" in
    "$release" | "" | */*) echo "${1:-$ZONE_BASE}/current ($release) isn't a release under ${1:-$ZONE_BASE}/releases" >&2; return 1 ;;
  esac
  printf '%s\n' "$release"
}

# The zone unit's baseline drop-in: its credential, its /opt and releases/ walls (only its own folder in /opt, only its
# current release in releases/, without fork/ or FORK.md, and nothing of root's scripts or of the baseline's own), its
# baseline nft table, and the filter's lines. zone_dropin <release> <ranges> <hide...>
# The team's zone holds no provider key: its agents reach DeepSeek through the metering proxy with a run's token
# (agent-team.sh). Every other harness's tasks read the key from the unit's credential. WALLS_HARNESS is walls' harness.
key_line() {
  if [ "${WALLS_HARNESS:-}" = team ]; then echo "# No provider key: the team's agents go through the metering proxy."; else echo "LoadCredential=deepseek:$KEY"; fi
}
meter_line() {
  [ "${WALLS_HARNESS:-}" != team ] || echo "ExecStartPre=+/usr/local/sbin/invz-nft-load $METER_RULE"
}
# A team batch's task checks run an arm's code: through the hide's bash wrapper, as its tool commands do (run-checks.mjs).
check_shell_line() {
  [ "${WALLS_HARNESS:-}" != team ] || echo "Environment=INVAPP_CHECK_SHELL=$HIDE_DIR/bash"
}
key_note() {
  [ "${WALLS_HARNESS:-}" = team ] || echo " Its DeepSeek key, a credential only the zone's unit reads."
}

zone_dropin() {
  local release=$1 ranges=$2 IFS=' '
  shift 2
  local hide=("$@")
  cat << DROPIN
# fork/baseline/zone.sh: the baseline's test zone alone.$(key_note)
[Unit]
# Its headless tasks' slice, there before the zone starts: the baseline's own table below names its cgroup.
Wants=$SLICE
After=$SLICE
[Service]
$(key_line)
# The tasks replay this fork's and Invincible-Agent's fixes: no newer copy of the fork in reach of the zone's agents. Of
# /opt only the zone's own folder, and of its releases/ only the current release (older rollback copies hidden, while node
# and current stay in place), without its fork/ or FORK.md; nothing of root's scripts or of the baseline's own.
TemporaryFileSystem=/opt:ro
BindReadOnlyPaths=$ZONE_BASE
TemporaryFileSystem=$ZONE_BASE/releases:ro
BindReadOnlyPaths=$release
InaccessiblePaths=${hide[*]}
# The baseline's own table: DNS through its resolver alone where the zone's agents run; the zone's port not from its tasks,
# whose loopback connections reach their own listeners alone, as the zone's unit reaches its own.
ExecStartPre=+/usr/local/sbin/invz-nft-load $WALLED_RULE
$(meter_line)
$(check_shell_line)
$(filter_dropin "$ranges")
DROPIN
}

# The zone's settings.json for walls: full access, no thread taken up again on restart, the baseline agent instance, and
# workflows enabled only for the team harness (the others run threads or headless tasks, never workflows).
# zone_settings <settings.json> <launcher> <harness>
zone_settings() {
  as_zone python3 -I - "$1" "$2" "$3" << 'PY'
import json, os, sys
path, launcher, harness = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
settings = json.load(open(path)) if os.path.exists(path) else {}
settings["defaultRuntimeMode"] = "full-access"
settings["continueThreadsAfterServerUpdate"] = False
settings["workflowsEnabled"] = harness == "team"
for overrides in settings.get("projectSettingsOverrides", {}).values():
    overrides.pop("continueThreadsAfterServerUpdate", None)
settings.setdefault("providerInstances", {})["invincible-baseline"] = {
    "driver": "acpRegistry",
    "displayName": "Invincible-Agent (baseline)",
    "enabled": True,
    "config": {"source": "local", "commandPath": launcher, "commandArgs": [], "customModels": ["deepseek-flash"]},
}
with open(path + ".new", "w") as out:
    json.dump(settings, out, indent=2)
os.replace(path + ".new", path)
PY
}

# Whether what the probe saw is the walls as meant: each path hidden, the server readable, the zone's own folder alone in
# /opt, its current release alone in releases/, nothing found elsewhere, the scan whole, the key in reach. The differences go to stderr.
walls_verdict() {
  local seen=$1 server=$2 path release expected=()
  shift 2
  release=$(basename "${server%/apps/server/dist/bin.mjs}")
  expected=("readable: $server" "invz-$INVAPP_ZONE" "release: $release")
  [ "${WALLS_HARNESS:-}" = team ] || expected+=("credential: readable by the zone")
  for path in "$@"; do expected+=("hidden: $path"); done
  diff <(printf '%s\n' "${expected[@]}" | sort) <(sort <<< "$seen") >&2
}

# What walls checked: the drop-in and launcher as they are, the release it hid, the agent's commit, folder and files'
# hash, the harness it was checked for and whether the zone hides the agent (that harness's). walls_state <commit>
# <release> <folder> <hash> <harness>; the runner reads release, folder and agent before each task.
walls_state() {
  printf 'dropin %s\nlauncher %s\nrelease %s\ncommit %s\nfolder %s\nagent %s\nharness %s\nagent-hidden %s\nwalled %s\nhide %s\n' \
    "$(sha256sum < "$DROPIN_DIR/baseline.conf" | cut -d' ' -f1)" "$(sha256sum < "$LAUNCHER" | cut -d' ' -f1)" "$2" "$1" "$3" "$4" \
    "$5" "$(agent_hidden "$5")" "$(hash_of "$WALLED_RULE")" "$(hide_state)"
  # The filter and resolver walls made: their containers, the CA and their configs, GitHub's addresses as walls read them,
  # and the egress rule.
  printf 'filter %s\nresolver %s\nca %s\nconf %s\ncorefile %s\nranges %s\negress %s\n' \
    "$(docker inspect -f '{{.Id}}' "$FILTER" 2> /dev/null || echo none)" \
    "$(docker inspect -f '{{.Id}}' "$RESOLVER" 2> /dev/null || echo none)" "$(hash_of "$FILTER_DIR/ca.crt")" \
    "$(hash_of "$FILTER_DIR/nginx.conf")" "$(hash_of "$FILTER_DIR/Corefile")" "$(hash_of "$FILTER_DIR/ranges")" \
    "$(hash_of "$EGRESS_DROPIN_DIR/baseline.conf")-$(hash_of "$EGRESS_RULE")"
}

# Whether walls proved the installed agent hidden from the team's tools (TEAM-BENCH.md, "What is counted"):
# "landlock+refusal" only where its in-unit check (hide/check.sh) said both walls hold, the shell's (Landlock) and the
# file tools' (IA's own refusal, behind the relay); anything else is "none", and a held-out batch is refused
# (run.mjs heldoutHide).
hide_state() {
  case "$(cat "$HIDE_STATE" 2> /dev/null)" in landlock+refusal) echo landlock+refusal ;; *) echo none ;; esac
}

# hide_verdict <check's output>: "landlock+refusal" where its last landlock line is exactly HIDDEN and its last refusal
# line exactly REFUSES; else "none" (INCOMPLETE, NOT HIDDEN, BREAKS WHAT TOOLS NEED, NOT IN PLACE, or a line missing).
hide_verdict() {
  [ "$(grep '^landlock: ' <<< "$1" | tail -n 1)" = "landlock: HIDDEN" ] \
    && [ "$(grep '^refusal: ' <<< "$1" | tail -n 1)" = "refusal: REFUSES" ] && echo landlock+refusal || echo none
}

# render_tool <name> <real>: hide/tool.sh for one command, its real binary run under the hide.
render_tool() {
  local template
  template=$(< "$HERE/hide/tool.sh")
  template=${template//@NAME@/"$1"}
  template=${template//@REAL@/"$2"}
  template=${template//@HELPER@/"$HIDE_DIR/landlock.py"}
  template=${template//@AGENTS@/"$HIDE_AGENTS"}
  template=${template//@CACHE@/"$HIDE_CACHE"}
  printf '%s\n' "$template"
}

# hidden_dirs: the hidden pair, the zone's user's, in a folder of root's that no tool writes in.
hidden_dirs() {
  install -d -m 755 "$HIDDEN" \
    && install -d -m 755 -o "$ZONE_USER" -g "$ZONE_USER" "$HIDE_AGENTS" "$HIDE_CACHE"
}

# install_hide: the helper and the wrappers (bash; rg where the machine has one, as IA's search runs it), root's, put in
# whole by one rename. What they hide must be real folders, there before (the helper refuses a link or a missing one).
install_hide() {
  local tool real
  hidden_dirs || return 1
  rm -rf "$HIDE_DIR.new"
  install -d -m 755 "$HIDE_DIR.new"
  install -m 644 "$HERE/hide/landlock.py" "$HIDE_DIR.new/landlock.py"
  install -m 644 "$HERE/hide/acp-outside.mjs" "$HIDE_DIR.new/acp-outside.mjs"
  for tool in bash rg; do
    real=$(type -P "$tool") || continue
    render_tool "$tool" "$real" > "$HIDE_DIR.new/$tool"
    chmod 755 "$HIDE_DIR.new/$tool"
  done
  rm -rf "$HIDE_DIR"
  mv "$HIDE_DIR.new" "$HIDE_DIR"
}

# A file's hash, or "none" without it.
hash_of() {
  if [ -f "$1" ]; then sha256sum < "$1" | cut -d' ' -f1; else echo none; fi
}

# Nothing of the zone's user runs; anything that does is listed, never killed.
zone_quiet() {
  if pgrep -u "$ZONE_USER" > /dev/null; then
    echo "processes of $ZONE_USER still run:" >&2
    pgrep -l -u "$ZONE_USER" >&2
    return 1
  fi
}

answers() {
  for _ in $(seq 1 240); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$INVAPP_PORT/.well-known/t3/environment" || true)" = 200 ] && return 0
    sleep 0.5
  done
  echo "the zone didn't answer on $INVAPP_PORT" >&2
  return 1
}

setup() {
  quiet
  if awk -v z="$INVAPP_ZONE" '$1 == z {found = 1} END {exit !found}' /etc/invz-deploy.zones 2> /dev/null; then
    echo "$INVAPP_ZONE is in /etc/invz-deploy.zones: not a test zone" >&2
    exit 1
  fi
  local listening
  listening=$(ss -H -ltn "sport = :$INVAPP_PORT") || { echo "ss can't say what listens on $INVAPP_PORT" >&2; exit 1; }
  if [ ! -e "/etc/systemd/system/$ZONE_UNIT" ] && [ -n "$listening" ]; then
    echo "port $INVAPP_PORT is taken" >&2
    exit 1
  fi
  # setup.sh installs these for every zone from the copy it runs from: they must be the installed ones already, so setting
  # up inv2t changes nothing of inv2a's.
  local pair differs=0
  for pair in nft-load.sh:/usr/local/sbin/invz-nft-load zone-health.sh:$INVZ_LIB/zone-health.sh zone.sh:$INVZ_LIB/zone.sh \
    userdata.py:$INVZ_LIB/userdata.py metrics.py:$INVZ_LIB/metrics.py backup.sh:$INVZ_LIB/backup.sh \
    vm/broker.py:$INVZ_LIB/vm/broker.py vm/sv.py:$INVZ_LIB/vm/sv.py vm/client.py:$INVZ_LIB/vm/client.py \
    vm/unroute.py:$INVZ_LIB/vm/unroute.py vm/git-remote-invz:$INVZ_LIB/vm/git-remote-invz; do
    cmp -s "$FORK/ultra/${pair%%:*}" "${pair#*:}" || { echo "${pair#*:} isn't this copy's ${pair%%:*}" >&2; differs=1; }
  done
  [ "$differs" = 0 ] || { echo "setup.sh would change files every zone uses: install them first, or use their commit" >&2; exit 1; }
  # The agents' runs honour a pause from their first; the other timers are off before they first fire.
  install -d -m 755 "$ZONE_ETC"
  touch "$ZONE_ETC/agents-paused"
  bash "$FORK/ultra/setup.sh" 8>&-
  systemctl disable --now "invz-$INVAPP_ZONE-backup.timer" "invz-$INVAPP_ZONE-backup-drill.timer" \
    "invz-$INVAPP_ZONE-agents.timer" "invz-$INVAPP_ZONE-health.timer"
  systemctl stop "invz-$INVAPP_ZONE-agents.service" "invz-$INVAPP_ZONE-health.service"
  systemctl list-timers --all --no-legend "invz-$INVAPP_ZONE-*"
  echo "next, from the workstation: fork/sync-ultra.sh --gate, then"
  echo "  INVAPP_BUILD_HOST=root@<ultra> INVAPP_ZONE=$INVAPP_ZONE INVAPP_PORT=$INVAPP_PORT fork/release-ultra.sh"
}

agent() {
  local commit=${1:-}
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || { echo "agent <commit>: invincible-agent's commit, 40 hex digits" >&2; exit 1; }
  quiet
  local build="$HIDE_CACHE/build-${commit:0:12}-baseline"
  local dir="$HIDE_AGENTS/invincible-agent-${commit:0:12}-baseline"
  hidden_dirs || exit 1
  # The build holds the agent's whole source and history, every later fix: it goes however this ends, and so does a
  # half-made install.
  as_zone sh -euc '
    build=$1 dir=$2 commit=$3 agents=$4
    trap '"'"'said=$?; rm -rf "$build"; [ "$said" = 0 ] || rm -rf "$dir"'"'"' EXIT
    # Earlier installs here, and in the home of the zone, where they were before the hidden pair moved off it.
    rm -rf "$build" "$agents"/invincible-agent-*-baseline "$HOME"/.local/lib/agents/invincible-agent-*-baseline \
      "$HOME/.cache/invincible-agent"
    git clone --quiet https://github.com/amiriteorg/invincible-agent.git "$build/src"
    git -C "$build/src" -c advice.detachedHead=false checkout --quiet "$commit"
    [ "$(git -C "$build/src" rev-parse HEAD)" = "$commit" ]
    export npm_config_cache="$build/npm"
    cd "$build/src"
    npm ci --ignore-scripts --no-audit --no-fund
    npm run build
    npm pack --silent --ignore-scripts --pack-destination "$build" > /dev/null
    set -- "$build"/invincible-agent-*.tgz
    mkdir -p "$dir"
    cd "$dir"
    printf "{\"private\":true,\"dependencies\":{\"invincible-agent\":\"file:%s\"}}\n" "$1" > package.json
    npm install --ignore-scripts --no-audit --no-fund
    npm audit signatures
    printf "%s\n" "$commit" > COMMIT
    node "$dir/node_modules/invincible-agent/dist/cli.js" --version
  ' agent "$build" "$dir" "$commit" "$HIDE_AGENTS"
  [ "$(agent_dir)" = "$dir $commit" ] || { echo "the install isn't the one agent folder it should be" >&2; exit 1; }
  echo "installed $dir"
}

# The CLIs a comparison runs headless, one a line from run.mjs pins (name, package, version, command), each installed as
# the zone's user as agents-update.mjs installs an agent: a folder of its own, scripts off, its signatures checked, then
# its scripts, and its --version must name it. No link on the zone's PATH: the runner takes each by its folder.
harnesses() {
  quiet
  local name pkg version command
  while read -r name pkg version command; do
    as_zone sh -euc '
      name=$1 pkg=$2 version=$3 command=$4
      dir="$HOME/.local/lib/agents/$name-$version-baseline"
      cache="$HOME/.cache/baseline-npm-$name"
      trap '"'"'said=$?; rm -rf "$cache"; [ "$said" = 0 ] || rm -rf "$dir"'"'"' EXIT
      rm -rf "$dir" "$cache"
      mkdir -p "$dir"
      cd "$dir"
      export npm_config_cache="$cache"
      printf "{\"private\":true}\n" > package.json
      npm install --ignore-scripts --no-audit --no-fund --save-exact "$pkg@$version"
      npm audit signatures
      npm rebuild "$pkg"
      answer=$("$dir/node_modules/.bin/$command" --version)
      case "$answer" in *"$version"*) ;; *) echo "$command --version said $answer, not $version" >&2; exit 1 ;; esac
      echo "installed $dir"
    ' harness "$name" "$pkg" "$version" "$command" < /dev/null
  done < <("$ZONE_BASE/node/bin/node" "$HERE/run.mjs" pins)
}

key() {
  local from=${1:-}
  [ -f "$from" ] || { echo "key <file>: a file of root's alone holding the key" >&2; exit 1; }
  case "$(stat -c '%U %a' "$from")" in "root 600" | "root 400") ;; *) echo "$from: root's alone, 0600 or 0400" >&2; exit 1 ;; esac
  install -d -m 700 "$ZONE_ETC/baseline"
  install -m 600 "$from" "$KEY"
  echo "the key is in $KEY (not printed)"
}

walls() {
  local harness=wrangler budget="" release agent commit pid seen path hidden
  while [ $# -gt 0 ]; do
    case "$1" in
      --harness | --budget)
        [ $# -ge 2 ] || { echo "walls [--harness <name>] [--budget <usd>, the team's]" >&2; exit 1; }
        if [ "$1" = --harness ]; then harness=$2; else budget=$2; fi
        shift 2
        ;;
      *) echo "walls [--harness <name>] [--budget <usd>, the team's]" >&2; exit 1 ;;
    esac
  done
  case "$harness" in
    wrangler | invincible-agent | claude-code | opencode)
      [ -z "$budget" ] || { echo "--budget: the team harness's alone" >&2; exit 1; }
      ;;
    team) team_budget "$budget" || exit 1 ;;
    *) echo "--harness: wrangler, invincible-agent, claude-code, opencode or team" >&2; exit 1 ;;
  esac
  # zone_dropin and walls_verdict read it: the team's zone holds no provider key.
  WALLS_HARNESS=$harness
  quiet
  vm_off || exit 1
  stub_resolv || exit 1
  hidden=$(agent_hidden "$harness")
  release=$(current_release) || exit 1
  [ -s "$KEY" ] || { echo "no key: zone.sh key <file> first" >&2; exit 1; }
  read -r agent commit <<< "$(agent_dir)" || { echo "zone.sh agent <commit> first" >&2; exit 1; }
  # Not checked from here on, until every check below has passed; and the zone is live again.
  rm -f "$WALLS_OK" "$TEARDOWN_OK"
  render_launcher "$agent" "$budget" > "$LAUNCHER.new" || exit 1
  chmod 755 "$LAUNCHER.new"
  mv "$LAUNCHER.new" "$LAUNCHER"
  # A team arm's tool commands reach the hide's wrappers first (agent-team.sh's PATH); checked below, once the zone runs.
  if [ "$harness" = team ]; then install_hide || exit 1; else rm -rf "$HIDE_DIR"; fi
  # The filter in front of the forges, new each time: GitHub's addresses as it publishes them, a CA and certificate, the
  # zone's hosts file and the container; then the zone's egress for it, which its egress unit puts in each time it loads.
  install -d -m 700 "$ZONE_ETC/baseline" "$FILTER_DIR"
  curl -fsS --max-time 30 -o "$FILTER_DIR/meta.json" https://api.github.com/meta \
    || { echo "GitHub's published addresses can't be read" >&2; exit 1; }
  published_ranges "$FILTER_DIR/meta.json" > "$FILTER_DIR/ranges" || exit 1
  filter_certs || exit 1
  zone_hosts /etc/hosts > "$FILTER_DIR/hosts" || exit 1
  resolver_hosts > "$FILTER_DIR/resolver-hosts" || exit 1
  zone_resolv > "$FILTER_DIR/resolv.conf"
  chmod 644 "$FILTER_DIR/hosts" "$FILTER_DIR/resolver-hosts" "$FILTER_DIR/resolv.conf"
  filter_up || exit 1
  egress_rule > "$EGRESS_RULE.new"
  /usr/local/sbin/invz-nft-load --validate "$EGRESS_RULE.new" > /dev/null || exit 1
  mv "$EGRESS_RULE.new" "$EGRESS_RULE"
  install -d -m 755 "$EGRESS_DROPIN_DIR"
  printf '# fork/baseline/zone.sh: the baseline filter in the zone egress table, each time it loads.\n[Service]\nExecStartPost=/usr/local/sbin/invz-nft-load %s\n' \
    "$EGRESS_RULE" > "$EGRESS_DROPIN_DIR/baseline.conf"
  # What the drop-in hides is there before the zone starts: systemd hides only what exists then, and the baseline's own
  # folders are filled later, in place. A path missing would fail the zone's start: no "-" on any.
  install -d -m 755 "$LIB"
  install -d -m 711 "$WORK"
  local hide=("$release/fork" "$release/FORK.md" "$ZONE_BASE/agents-update.mjs" "$INVZ_LIB" "$LIB" "$WORK")
  # A Claude Code or OpenCode batch: the installed agent hidden from the zone's unit too, so that no process of the zone's
  # shows it to a task's unit of the same user (its /proc/<pid>/root); hidden as the real folder it must be.
  if [ "$hidden" = yes ]; then
    real_dirs "$agent" "$ZONE_BASE" || exit 1
    hide+=("$agent")
  fi
  # The team's tasks replay this fork's root scripts too, and root's installed commands are newer: hidden from the zone's
  # unit for this harness alone (its library, $INVZ_LIB, is for every harness). The unit's ExecStartPre=+ lines run them
  # outside these walls.
  if [ "$harness" = team ]; then
    while IFS= read -r path; do hide+=("$path"); done < <(fork_commands /usr/local/sbin)
  fi
  for path in "${hide[@]}"; do there "$path" || { echo "nothing to hide at $path: the walls would miss it" >&2; exit 1; }; done
  # A headless task's unit runs in the baseline slice: made before the zone starts, which loads the table naming its cgroup.
  # Its loopback connections carry a mark of their own, from the zone's.
  local mark
  mark=$(task_mark "$(zone_mark "$ZONE_ETC/loopback.nft")") || exit 1
  printf '[Unit]\nDescription=Zone %s: its baseline headless tasks (fork/baseline/zone.sh)\n\n[Slice]\n' "$INVAPP_ZONE" \
    > "/etc/systemd/system/$SLICE"
  walled_rule "$ZONE_CGROUP" "$SLICE_CGROUP" "$mark" "$FILTER_DIR/ranges" > "$WALLED_RULE.new" || exit 1
  /usr/local/sbin/invz-nft-load --validate "$WALLED_RULE.new" > /dev/null || exit 1
  mv "$WALLED_RULE.new" "$WALLED_RULE"
  # A team batch's agents reach the metering proxy: its slice must be there (meter-route.sh), as nft resolves it on load.
  if [ "$harness" = team ]; then
    systemctl is-active --quiet "$METER_SLICE" \
      || { echo "the metering proxy isn't in its slice ($METER_CGROUP): fork/baseline/meter-route.sh first" >&2; exit 1; }
    meter_rule "$(zone_mark "$ZONE_ETC/loopback.nft")" > "$METER_RULE.new" || exit 1
    /usr/local/sbin/invz-nft-load --validate "$METER_RULE.new" > /dev/null || exit 1
    mv "$METER_RULE.new" "$METER_RULE"
  fi
  install -d -m 755 "$DROPIN_DIR"
  zone_dropin "$release" "$FILTER_DIR/ranges" "${hide[@]}" > "$DROPIN_DIR/.baseline.conf"
  mv "$DROPIN_DIR/.baseline.conf" "$DROPIN_DIR/baseline.conf"
  as_zone mkdir -p "/home/$ZONE_USER/baseline/transcripts" "/home/$ZONE_USER/baseline/sessions"
  # Full access; a restart, the runner's only stop, never takes a run up again; workflows on for the team harness alone.
  zone_settings "$ZONE_DATA/settings.json" "$LAUNCHER" "$harness"
  systemctl daemon-reload
  # Stopped first: the zone's egress table goes while its unit restarts, and comes back with the filter's rule in it.
  systemctl stop "$ZONE_UNIT"
  systemctl restart "invz-$INVAPP_ZONE-egress.service"
  systemctl start "$ZONE_UNIT"
  answers
  # As the zone's agents see the machine: inside its unit's mount namespace, as its user.
  pid=$(systemctl show -p MainPID --value "$ZONE_UNIT")
  [ "$pid" -gt 0 ] || { echo "the zone has no main process" >&2; exit 1; }
  seen=$(nsenter -t "$pid" -m -S "$(id -u "$ZONE_USER")" -G "$(id -g "$ZONE_USER")" -- sh -c "$PROBE" probe / /opt "$ZONE_BASE/releases" 600 \
    "/run/credentials/$ZONE_UNIT/deepseek" "${hide[@]}" "$release/apps/server/dist/bin.mjs" 8>&-)
  echo "$seen"
  walls_verdict "$seen" "$release/apps/server/dist/bin.mjs" "${hide[@]}" \
    || { echo "the walls aren't as meant: the differences are above" >&2; exit 1; }
  # Each client the agents have, from the zone and from a task's unit: an allowed fetch goes through the filter, a task
  # repository is refused, and GitHub's address and DNS servers past the filter aren't reached.
  "$ZONE_BASE/node/bin/node" "$HERE/run.mjs" reach 8>&- \
    || { echo "the zone's reach isn't as meant: the difference is above" >&2; exit 1; }
  printf 'refused\n' > "$WORK/egress-github"
  # The install hidden from a team arm's tool commands: recorded only where the in-unit check says HIDDEN. Otherwise the
  # wrappers go (the tools run as before) and a held-out batch stays refused (run.mjs heldoutHide).
  local verdict=none said
  if [ "$harness" = team ]; then
    said=$(bash "$HERE/hide/check.sh" "$INVAPP_ZONE" "$HIDE_DIR" "$HIDE_AGENTS" "$HIDE_CACHE" "$LAUNCHER" 8>&-) || true
    echo "$said"
    verdict=$(hide_verdict "$said")
    [ "$verdict" = landlock+refusal ] || rm -rf "$HIDE_DIR"
  fi
  printf '%s\n' "$verdict" > "$HIDE_STATE.new"
  mv "$HIDE_STATE.new" "$HIDE_STATE"
  # The release hidden is the one read at the start: one switched in since would be another, and unchecked.
  local hash
  hash=$(agent_hash "$agent") || { echo "the agent's files can't be hashed" >&2; exit 1; }
  walls_state "$commit" "$release" "$agent" "$hash" "$harness" > "$WALLS_OK.new"
  mv "$WALLS_OK.new" "$WALLS_OK"
  echo "walls in place for $commit and $harness's batches; the filter refuses the task repositories to the zone's clients"
}

# The meter's commit (METER_COMMIT_FILE), or exit 1: no batch runs on a meter it can't name.
meter_commit() {
  local commit
  commit=$(cat "$METER_COMMIT_FILE" 2> /dev/null) && [ -n "$commit" ] \
    || { echo "the meter's commit can't be read ($METER_COMMIT_FILE): no batch runs on a meter it can't name" >&2; return 1; }
  [[ $commit =~ ^[0-9a-f]{40}$ ]] \
    || { echo "the meter's commit isn't one ($METER_COMMIT_FILE: '$commit'): no batch runs on a meter it can't name" >&2; return 1; }
  echo "$commit"
}

# same_meter <meta.json> <meter>: a batch goes on only on the meter it began on, or exit 1.
same_meter() {
  local began
  began=$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("meter", ""))' "$1") || return 1
  [ "$began" = "$2" ] \
    || { echo "this batch began on meter ${began:-(none recorded)}; the meter is now $2: a new run's folder for this one" >&2; return 1; }
}

# team_agent <harness> <commit>: a team batch only on the pinned agent (TEAM_AGENT), or exit 1.
team_agent() {
  [ "$1" != team ] || [ "$2" = "$TEAM_AGENT" ] || {
    echo "a team batch runs invincible-agent $TEAM_AGENT (TEAM-BENCH.md, \"The arms\"); the zone has $2: zone.sh agent $TEAM_AGENT" >&2
    return 1
  }
}

# agent_version <agent folder>: the installed invincible-agent package's version, or exit 1.
agent_version() {
  local file=$1/node_modules/invincible-agent/package.json version
  version=$(as_zone python3 -I -c 'import json, sys
d = json.load(open(sys.argv[1]))
print(d["version"] if d.get("name") == "invincible-agent" else "")' "$file" 2> /dev/null) || version=""
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] \
    || { echo "the agent's version can't be read ($file): a batch names the agent it runs" >&2; return 1; }
  echo "$version"
}

# batch_meta <meta.json> <commit> <egress> <harness> <version> <meter> <agent version>: a run folder's meta, the meter's
# commit where one prices the batch.
batch_meta() {
  python3 -I - "$@" << 'PY'
import datetime, json, sys
out, commit, egress, harness, version, meter, agent_version = sys.argv[1:8]
agents = {
    "wrangler": f"invincible-agent at {commit} ({agent_version}), ACP, its default mode, --max-budget-usd 1 --timeout 2700",
    "invincible-agent": f"invincible-agent at {commit} ({agent_version}), headless (-p -), --max-budget-usd 1 --timeout 2700",
    "claude-code": f"Claude Code {version}, headless (--print), on DeepSeek's Anthropic endpoint",
    "opencode": f"OpenCode {version}, headless (run --auto), its own DeepSeek provider",
    "team": f"invincible-agent at {commit} ({agent_version}), ACP, its default mode, through the team workflow, --max-budget-usd {version} --timeout 5400",
}
meta = {
    "date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "commit": commit,
    "harness": harness,
    "agent": agents[harness],
    **({"budget": version} if harness == "team" else {}),
    **({"meter": meter} if meter else {}),
    "egress": "the baseline filter refused the task repositories to the zone's clients, from the zone and a task's unit"
    if egress == "refused" else f"GitHub answered the zone's user with {egress}",
}
json.dump(meta, open(out, "w"), indent=2)
PY
}

run() {
  quiet
  local out agent commit agent_version harness=wrangler version="" arg next="" meter=""
  # The harness the runner gets, seen here too: the run's folder names it, and goes on only with it.
  for arg in "$@"; do
    [ "$next" != harness ] || harness=$arg
    next=$([ "$arg" = --harness ] && echo harness || true)
  done
  case "$harness" in
    wrangler | invincible-agent) ;;
    claude-code | opencode) version=$("$ZONE_BASE/node/bin/node" "$HERE/run.mjs" pins | awk -v h="$harness" '$1 == h {print $3}') ;;
    # The team's version is its launcher's run budget: a batch goes on only with the budget it began with.
    team)
      version=$(grep -o -E -e '--max-budget-usd [0-9.]+ --timeout 5400' "$LAUNCHER" 2> /dev/null | cut -d' ' -f2) || version=""
      [ -n "$version" ] || { echo "the launcher isn't the team's: zone.sh walls --harness team --budget <usd>" >&2; exit 1; }
      ;;
    *) echo "--harness: wrangler, invincible-agent, claude-code, opencode or team" >&2; exit 1 ;;
  esac
  # The batches the meter prices name it, before anything changes.
  case "$harness" in
    team | claude-code | opencode) meter=$(meter_commit) || exit 1 ;;
  esac
  vm_off || exit 1
  rm -f "$TEARDOWN_OK"
  read -r agent commit <<< "$(agent_dir)" || { echo "zone.sh agent <commit> first" >&2; exit 1; }
  agent_version=$(agent_version "$agent") || exit 1
  team_agent "$harness" "$commit" || exit 1
  # Only on what walls checked last, and passed: its drop-in, launcher, release and agent, as they are now, for this
  # harness's batch.
  [ -f "$DROPIN_DIR/baseline.conf" ] && [ -f "$LAUNCHER" ] && [ -d "$LIB" ] && [ -f "$WALLS_OK" ] \
    && [ "$(walls_state "$commit" "$(readlink -f "$ZONE_BASE/current")" "$agent" "$(agent_hash "$agent")" "$harness")" = "$(cat "$WALLS_OK")" ] \
    || { echo "the walls weren't checked as they are now, for $harness (another harness, drop-in, launcher, release or agent): zone.sh walls --harness $harness" >&2; exit 1; }
  # Into $LIB, never in its place: the zone's unit hides the folder it saw at its start, and a new one would be in reach.
  rm -rf "$LIB/fork.new"
  install -d -m 755 "$LIB/fork.new/workflows"
  cp -R "$FORK/baseline" "$LIB/fork.new/"
  cp -R "$FORK/workflows/lib" "$LIB/fork.new/workflows/"
  chown -R root:root "$LIB/fork.new"
  chmod -R go-w,a+rX "$LIB/fork.new"
  rm -rf "$LIB/fork"
  mv "$LIB/fork.new" "$LIB/fork"
  out="$WORK/runs/$(date -u +%Y%m%dT%H%M%SZ)"
  if [ "${1:-}" = --out ]; then
    out=${2:?--out <a run folder>}
    shift 2
    case "${out#"$WORK/runs/"}" in "$out" | "" | */* | .*) echo "--out: a run's folder, $WORK/runs/<utc>" >&2; exit 1 ;; esac
    [ -f "$out/meta.json" ] || { echo "--out: $out isn't a run's folder" >&2; exit 1; }
  fi
  install -d -m 711 "$WORK"
  install -d -m 700 "$WORK/runs" "$out"
  # A run goes on only with the agent it began with: its records name that one.
  if [ -f "$out/meta.json" ]; then
    [ "$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("commit", ""))' "$out/meta.json")" = "$commit" ] \
      || { echo "$out began with another agent than $commit: a new run's folder for this one" >&2; exit 1; }
    [ "$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("harness", "wrangler"))' "$out/meta.json")" = "$harness" ] \
      || { echo "$out began with another harness than $harness: a new run's folder for this one" >&2; exit 1; }
    [ "$harness" != team ] \
      || [ "$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("budget", ""))' "$out/meta.json")" = "$version" ] \
      || { echo "$out began with another run budget than \$$version: a new run's folder for this one" >&2; exit 1; }
    [ -z "$meter" ] || same_meter "$out/meta.json" "$meter" || exit 1
  fi
  [ -f "$out/meta.json" ] \
    || batch_meta "$out/meta.json" "$commit" "$(cat "$WORK/egress-github" 2> /dev/null || echo unknown)" "$harness" "$version" "$meter" "$agent_version"
  # The runner's unit takes the lock as this step lets it go, and holds it while it runs: no step changes the zone under a
  # batch. flock holds it alone (-o): nothing the runner starts keeps it past the unit.
  systemd-run --unit=invz-baseline --collect --quiet -E HOME=/root -E BASELINE_WORK="$WORK" \
    flock -o -w 60 "$LOCK" "$ZONE_BASE/node/bin/node" "$LIB/fork/baseline/run.mjs" run "$out" "$@"
  echo "started: journalctl -u invz-baseline -f; the results in $out"
}

teardown() {
  local unit state
  rm -f "$TEARDOWN_OK"
  # The runner first, then the zone: systemctl stop waits for each. The egress rules stay until nothing of the zone's user
  # runs, so nothing it started reaches past them.
  if [ "$(systemctl is-active invz-baseline.service 2> /dev/null || true)" != inactive ]; then
    systemctl stop invz-baseline.service
  fi
  # The runner held the lock; with it stopped, this step takes it, waiting for one still running.
  lock 60
  # A team batch's runner that stopped short of putting the zone's own data back (its mark in $WORK): back first, the zone
  # left stopped.
  if [ -e "$WORK/zone-aside" ]; then
    "$ZONE_BASE/node/bin/node" "$HERE/run.mjs" zone-back 8>&- \
      || { echo "the zone's own data couldn't be put back: nothing is removed" >&2; exit 1; }
  fi
  systemctl disable --now "$ZONE_UNIT"
  for unit in invz-baseline.service "$ZONE_UNIT"; do
    state=$(systemctl is-active "$unit" 2> /dev/null || true)
    case "$state" in inactive | failed) ;; *) echo "$unit is $state: nothing is removed" >&2; exit 1 ;; esac
  done
  zone_quiet || { echo "nothing is removed" >&2; exit 1; }
  systemctl disable --now "invz-$INVAPP_ZONE-egress.service"
  state=$(systemctl is-active "invz-$INVAPP_ZONE-egress.service" 2> /dev/null || true)
  case "$state" in inactive | failed) ;; *) echo "the egress unit is $state: nothing else is removed" >&2; exit 1 ;; esac
  # The filter before the drop-ins: one that isn't the baseline's stops the teardown with the zone's walls still written.
  filter_down || { echo "nothing else is removed" >&2; exit 1; }
  rm -f "$DROPIN_DIR/baseline.conf" "$EGRESS_DROPIN_DIR/baseline.conf"
  rmdir "$DROPIN_DIR" "$EGRESS_DROPIN_DIR" 2> /dev/null || true
  systemctl stop "$SLICE" 2> /dev/null || true
  rm -f "/etc/systemd/system/$SLICE"
  rm -rf "$ZONE_ETC/baseline" "$LAUNCHER" "$LIB"
  nft delete table inet "invz_$INVAPP_ZONE" 2> /dev/null || true
  nft delete table inet "invz_${INVAPP_ZONE}_lo" 2> /dev/null || true
  nft delete table inet "$WALLED_TABLE" 2> /dev/null || true
  systemctl daemon-reload
  install -d -m 711 "$WORK"
  date -u +%Y-%m-%dT%H:%M:%SZ > "$TEARDOWN_OK"
  echo "the runner and the zone are stopped; the results stay in $WORK/runs"
}

purge() {
  [ -f "$TEARDOWN_OK" ] || { echo "no teardown that finished: zone.sh teardown first" >&2; exit 1; }
  [ "$(systemctl is-enabled "$ZONE_UNIT" 2> /dev/null)" != enabled ] || { echo "the zone is enabled again: teardown first" >&2; exit 1; }
  zone_quiet || { echo "nothing is removed" >&2; exit 1; }
  local unit
  for unit in "$ZONE_UNIT" "invz-$INVAPP_ZONE-egress.service" "invz-$INVAPP_ZONE-agents.service" \
    "invz-$INVAPP_ZONE-agents.timer" "invz-$INVAPP_ZONE-health.service" "invz-$INVAPP_ZONE-health.timer" \
    "invz-$INVAPP_ZONE-backup.service" "invz-$INVAPP_ZONE-backup.timer" "invz-$INVAPP_ZONE-backup-drill.service" \
    "invz-$INVAPP_ZONE-backup-drill.timer" "invz-$INVAPP_ZONE-vm.socket" "invz-$INVAPP_ZONE-vm@.service" \
    "invz-$INVAPP_ZONE-vm.slice" "$SLICE"; do
    rm -f "/etc/systemd/system/$unit"
  done
  systemctl daemon-reload
  if id "$ZONE_USER" > /dev/null 2>&1; then
    userdel -r "$ZONE_USER" || { echo "userdel $ZONE_USER failed: its user and home are still there, and nothing more is removed" >&2; exit 1; }
  fi
  rm -rf "$ZONE_BASE" "$ZONE_ETC" "$ZONE_BACKUPS" "/usr/local/bin/invapp-$INVAPP_ZONE" "/run/invz-$INVAPP_ZONE.lock" \
    "/run/invz-$INVAPP_ZONE.started" "$WORK/source" "$WORK/stage" "$WORK/packages" "$WORK/egress-github" "$TEARDOWN_OK"
  echo "inv2t is gone; the results stay in $WORK/runs"
}

main() {
  [ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
  local step=${1:-}
  shift || true
  case "$step" in
    # teardown stops the runner, which holds the lock, before it takes the lock itself.
    teardown) teardown ;;
    setup | agent | harnesses | key | walls | run | purge)
      lock
      "$step" "$@"
      ;;
    *) sed -n '2,21p' "$0" >&2; exit 2 ;;
  esac
}

# Sourced (fork/baseline/zone.test.ts), it only defines its steps and the parts they share.
[ "${BASH_SOURCE[0]}" != "$0" ] || main "$@"
