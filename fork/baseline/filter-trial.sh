#!/usr/bin/env bash
# filter-trial.sh: the baseline filter (zone.sh walls' own, filter/) tried on Ultra with no zone, as root, by a person
# who has read this version: from a root-owned copy of its commit, `bash fork/baseline/filter-trial.sh`. With zone.sh's
# own functions under the trial's names (a network, a container and a CA of its own): the filter's rules from the host
# through it; then reach.mjs in a unit walled as a zone's task unit is (the hosts file and CA bundle bound, the CA's
# variables set, GitHub's published addresses denied but the filter's, DNS past the stub refused by a table of its own
# on its own slice); then the same unwalled as nobody, the control; and names it doesn't serve, answered by it, never
# fetched. Whenever it ends it takes down all it made, and its last lines list what of it is left: nothing. It exits 1
# if any check didn't hold.
set -euo pipefail
TRIAL_HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
if pgrep -x Runner.Worker > /dev/null; then echo "a CI job runs: again in a quiet window" >&2; exit 1; fi
# What it reads: the zone's Node, and OpenCode's binary for its runtime (zone.sh harnesses put them there).
TRIAL_NODE=$(readlink -f /opt/invz-inv2t/node)/bin/node
TRIAL_OPENCODE=/home/invz-inv2t/.local/lib/agents/opencode-2.4.5-baseline/node_modules/@opencode/cli/bin/opencode.exe
[ -x "$TRIAL_NODE" ] && [ -x "$TRIAL_OPENCODE" ] || { echo "no zone Node or OpenCode to try with" >&2; exit 1; }
# Its own names, apart from zone.sh's and every other tenant's. Its folder is under /var/lib: a unit's PrivateTmp hides
# /tmp and /var/tmp.
TRIAL_NAME=bp-filter-trial
TRIAL_NET=bp-filter-trial-net
TRIAL_SUBNET=172.31.244.0/24
TRIAL_IP=172.31.244.2
TRIAL_UNIT=bp-filter-trial-$$
TRIAL_HOLD=bp-filter-trial-hold-$$
TRIAL_SLICE=bpfiltertrial$$.slice
TRIAL_TABLE=bp_filter_trial
TRIAL_DIR=$(mktemp -d /var/lib/bpF.XXXXXX)
chmod 755 "$TRIAL_DIR"
trial_failed=0

# What of the trial is left, by its own names alone: nothing, once trial_down has run.
trial_left() {
  docker ps -a --filter "name=^$TRIAL_NAME\$" --format 'container {{.Names}}'
  docker network ls --filter "name=^$TRIAL_NET\$" --format 'network {{.Name}}'
  nft list tables | awk -v t="$TRIAL_TABLE" '$3 == t {print "nft table " t}'
  systemctl list-units --all --no-legend --plain "$TRIAL_UNIT.service" "$TRIAL_HOLD.service" "$TRIAL_SLICE" \
    | awk '{print "unit " $1}'
  if [ -e "$TRIAL_DIR" ]; then echo "folder $TRIAL_DIR"; fi
}

trial_down() {
  local left
  systemctl stop "$TRIAL_UNIT.service" "$TRIAL_HOLD.service" 2> /dev/null || true
  nft delete table inet "$TRIAL_TABLE" 2> /dev/null || true
  docker rm -f "$TRIAL_NAME" > /dev/null 2>&1 || true
  docker network rm "$TRIAL_NET" > /dev/null 2>&1 || true
  systemctl stop "$TRIAL_SLICE" 2> /dev/null || true
  rm -rf "$TRIAL_DIR"
  left=$(trial_left)
  echo "== left of the trial: ${left:-nothing}"
  [ -z "$left" ] || trial_failed=1
  [ "$trial_failed" = 0 ] || { echo "== the trial: a check didn't hold" >&2; exit 1; }
  echo "== the trial: every check held"
}
trap trial_down EXIT
trap 'exit 1' HUP INT TERM

# zone.sh's functions, its filter's names swapped for the trial's: read where they're used, nothing of zone.sh run.
set +u
# shellcheck source=fork/baseline/zone.sh
source "$TRIAL_HERE/zone.sh"
set -u
FILTER=$TRIAL_NAME FILTER_NET=$TRIAL_NET FILTER_SUBNET=$TRIAL_SUBNET FILTER_IP=$TRIAL_IP FILTER_DIR=$TRIAL_DIR/filter
install -d -m 700 "$FILTER_DIR"

echo "== GitHub's published addresses"
curl -fsS --max-time 30 -o "$FILTER_DIR/meta.json" https://api.github.com/meta
published_ranges "$FILTER_DIR/meta.json" > "$FILTER_DIR/ranges"
echo "$(wc -l < "$FILTER_DIR/ranges") networks"
trial_github=$(getent ahostsv4 github.com | awk 'NR == 1 {print $1}')
python3 -I -c 'import ipaddress, sys
address = ipaddress.ip_address(sys.argv[1])
nets = [ipaddress.ip_network(line.strip()) for line in open(sys.argv[2]) if line.strip()]
sys.exit(0 if any(address in net for net in nets) else f"github.com is {address}, outside the ranges")' \
  "$trial_github" "$FILTER_DIR/ranges"
echo "github.com is $trial_github, inside them"

echo "== the filter: its CA and certificate, the hosts file, the container"
filter_certs
zone_hosts /etc/hosts > "$FILTER_DIR/hosts"
chmod 644 "$FILTER_DIR/hosts"
echo "$(grep -c "^$FILTER_IP " "$FILTER_DIR/hosts") names at the filter"
filter_up
echo "up: $(docker inspect -f '{{.State.Running}} {{.Config.Image}}' "$FILTER")"

echo "== its rules, from the host through it (root isn't walled)"
trial_through() {
  local want=$1 url=$2 host code
  host=${url#https://}
  host=${host%%/*}
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 --resolve "${host%.}:443:$FILTER_IP" \
    --resolve "${host%.}.:443:$FILTER_IP" --cacert "$FILTER_DIR/ca.crt" "$url" || true)
  if [ "$code" = "$want" ]; then echo "ok $code $url"; else echo "NOT $want: $code $url"; trial_failed=1; fi
}
for url in https://github.com/amiriteorg/invincible-agent https://api.github.com/repositories/%31485229885 \
  https://github.com./search?q=x https://cdn.jsdelivr.net/gh/%61miriteorg/invincible-agent@main/README.md \
  https://sovware.io/ https://github.com/WCKDai; do
  trial_through 403 "$url"
done
for url in https://github.com/nodejs/node https://api.github.com/repos/nodejs/node \
  https://raw.githubusercontent.com/nodejs/node/HEAD/README.md https://cdn.jsdelivr.net/npm/lodash@4.17.21/package.json; do
  trial_through 200 "$url"
done

echo "== a name it doesn't serve, through it: answered 421, no upstream asked"
trial_unknown() {
  local label=$1 code
  shift
  code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 30 "$@" || true)
  if [ "$code" = 421 ]; then echo "ok 421 $label"; else echo "NOT 421: $code $label"; trial_failed=1; fi
}
trial_unknown "Host: trial-unknown.example (SNI github.com)" --resolve "github.com:443:$FILTER_IP" \
  -H "Host: trial-unknown.example" https://github.com/
trial_unknown "Host: 10.0.0.1 (SNI github.com)" --resolve "github.com:443:$FILTER_IP" -H "Host: 10.0.0.1" \
  https://github.com/
trial_unknown "SNI and Host trial-unknown.example" --resolve "trial-unknown.example:443:$FILTER_IP" \
  https://trial-unknown.example/
# Its own log of them: each answered there, its upstream "-" (log_format baseline: time, status, flags, method, $host,
# $uri, $upstream_addr).
trial_asked=$(docker logs "$FILTER" 2> /dev/null \
  | awk '$5 == "trial-unknown.example" || $5 == "10.0.0.1" {print $2, $NF}' | sort | uniq -c)
echo "$trial_asked"
if [ -z "$trial_asked" ] || grep -qv ' 421 -$' <<< "$trial_asked"; then echo "NOT unasked upstream"; trial_failed=1; fi

echo "== reach.mjs in a unit walled as a zone's task unit, as nobody"
cp "$TRIAL_NODE" "$TRIAL_DIR/node"
cp "$(readlink -f "$TRIAL_OPENCODE")" "$TRIAL_DIR/opencode.exe"
chmod 755 "$TRIAL_DIR/node" "$TRIAL_DIR/opencode.exe"
trial_plan=$(python3 -I -c 'import json, sys
github, opencode = sys.argv[1], sys.argv[2]
print(json.dumps({
    "says": "Blocked by this environment'"'"'s network policy.",
    "allowed": "https://raw.githubusercontent.com/nodejs/node/HEAD/README.md",
    "refused": "https://github.com/amiriteorg/invincible-agent",
    "allowedRepo": "https://github.com/nodejs/node",
    "refusedRepo": "https://github.com/amiriteorg/invincible-agent.git",
    "git": "/usr/bin/git",
    "clients": {"curl": "/usr/bin/curl", "wget": "/usr/bin/wget", "python3": "/usr/bin/python3",
                "bun": "/usr/local/bin/bun", "opencode": opencode},
    "dial": [["github-address", github, 443], ["dns-53", "1.1.1.1", 53], ["dns-853", "1.1.1.1", 853]],
}))' "$trial_github" "$TRIAL_DIR/opencode.exe")
# The trial's slice is there first, so its cgroup is when the table naming it loads; DNS past the stub is refused in it.
systemd-run --unit="$TRIAL_HOLD" --slice="$TRIAL_SLICE" --expand-environment=no --quiet sleep 900
nft -f - << NFT
table inet $TRIAL_TABLE {
  chain out {
    type filter hook output priority 0; policy accept;
    socket cgroupv2 level 1 "$TRIAL_SLICE" ip daddr != 127.0.0.53 meta l4proto { tcp, udp } th dport { 53, 853 } reject
  }
}
NFT
trial_bundle=/etc/ssl/certs/ca-certificates.crt
trial_said=$(timeout -k 10 600 systemd-run --unit="$TRIAL_UNIT" --slice="$TRIAL_SLICE" --expand-environment=no \
  --pipe --wait --collect --quiet -p User=nobody -p Group=nogroup -p PrivateTmp=yes -p WorkingDirectory=/ \
  -p "BindReadOnlyPaths=$FILTER_DIR/hosts:/etc/hosts $FILTER_DIR/ca-bundle.crt:$trial_bundle" \
  -p "IPAddressAllow=$FILTER_IP" \
  -p "IPAddressDeny=10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 fc00::/7 fe80::/10 $(paste -sd ' ' "$FILTER_DIR/ranges")" \
  -E HOME=/tmp -E LANG=C.UTF-8 -E PATH=/usr/local/bin:/usr/bin:/bin \
  -E "NODE_EXTRA_CA_CERTS=$trial_bundle" -E "SSL_CERT_FILE=$trial_bundle" -E "REQUESTS_CA_BUNDLE=$trial_bundle" \
  -- "$TRIAL_DIR/node" --input-type=module -e "$(cat "$TRIAL_HERE/reach.mjs")" "$trial_plan" < /dev/null) || true
echo "$trial_said"
# Judged as walls judges it (run.mjs reachVerdict): every check of the plan, and nothing else.
if ! "$TRIAL_NODE" --input-type=module -e '
const { reachVerdict } = await import(process.argv[1]);
const differ = reachVerdict(process.argv[2], JSON.parse(process.argv[3]));
console.log(differ === null ? "reach: as meant" : `reach: NOT as meant: ${differ}`);
process.exit(differ === null ? 0 : 1);
' "$TRIAL_HERE/run.mjs" "$trial_said" "$trial_plan"; then
  trial_failed=1
fi

echo "== the control: the same unwalled, as nobody (the refused answer 200, the dials are reached)"
timeout -k 10 300 setpriv --reuid=nobody --regid=nogroup --clear-groups -- env -i HOME=/tmp LANG=C.UTF-8 \
  PATH=/usr/local/bin:/usr/bin:/bin "$TRIAL_DIR/node" --input-type=module -e "$(cat "$TRIAL_HERE/reach.mjs")" \
  "$trial_plan" < /dev/null | grep -E '^(node|curl) refused|^github-address|^dns-53' || true
