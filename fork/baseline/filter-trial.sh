#!/usr/bin/env bash
# filter-trial.sh: the baseline's walls (zone.sh walls' own) tried on Ultra with no zone running, as root, by a person who
# has read this version: from a root-owned copy of its commit, `bash fork/baseline/filter-trial.sh`. With zone.sh's own
# functions under the trial's names: the filter and its resolver (hardened, labelled as the trial's own), the filter's
# rules from the host, the resolver's answers, a network of another's left alone; a stand-in zone (listeners on 7491 and an
# ephemeral port as the zone's user, walled by the zone's drop-in lines, filter_dropin's) and the baseline's own table
# loaded through the guard. Then reach.mjs from the stand-in zone's namespace and cgroup, and from a unit walled as a
# task's (as the zone's user, in a slice of its own, with PIDs of its own and the zone's data hidden), where the zone's
# port and listener, its process's root and its data, resolved's sockets and DoH must be out of reach, and its own
# listeners on 127.0.0.1 and ::1 in reach; and the same unwalled, the control, where each of those out of reach must
# come out otherwise (its own listeners are in reach there too, so the control leaves them out). OpenCode's binary it
# reads as the zone's user from the folder its last batch pinned: that batch's harness.json in
# /var/lib/invz-baseline/runs, which the runner writes as an OpenCode batch starts. On a zone that has run none, the
# trial stops there, before any check, and says why. Whenever it ends it takes down what it made, each only where it
# carries this run's label or mark, and its last lines list what of it is left: nothing. It exits 1 if any check didn't
# hold.
#
# Not tried here: the zone's per-user egress table (fork/ultra/invz-egress.nft, `meta skuid`), which the stand-in zone and
# the task's unit don't get, so the trial's control can run as the zone's user unwalled. Its rules (the private networks
# refused, DNS past the host's stub refused to the zone's user anywhere, the zone's loopback mark) and the baseline's
# lines in it (egress_rule) are walls', on the real zone: there `zone.sh walls` checks the reach with them in.
set -euo pipefail
TRIAL_HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
if pgrep -x Runner.Worker > /dev/null; then echo "a CI job runs: again in a quiet window" >&2; exit 1; fi
TRIAL_USER=invz-inv2t
id "$TRIAL_USER" > /dev/null 2>&1 || { echo "no $TRIAL_USER: the zone's user is what the trial runs as" >&2; exit 1; }
# Nothing of the zone's user runs: what the trial reads in its home stays as it read it, and the zone's port is free.
if pgrep -u "$TRIAL_USER" > /dev/null; then echo "processes of $TRIAL_USER run: tear the zone down first" >&2; exit 1; fi
# What listens, read whole: under pipefail, `ss | grep -q` can fail by grep's early exit and read a taken port as free.
trial_listening=$(ss -H -ltn "sport = :7491")
[ -z "$trial_listening" ] || { echo "port 7491 is taken: the trial's stand-in zone listens there" >&2; exit 1; }
[ -x /usr/local/sbin/invz-nft-load ] || { echo "no nft guard (fork/ultra/setup.sh installs it)" >&2; exit 1; }
# The zone's Node, root's, in the zone's folder; the trial runs its own copy.
TRIAL_NODE=$(readlink -f /opt/invz-inv2t/node)/bin/node
[ -x "$TRIAL_NODE" ] || { echo "no zone Node to try with" >&2; exit 1; }
# Its own names, apart from zone.sh's and every other tenant's. Its folder is under /var/lib: a unit's PrivateTmp hides
# /tmp and /var/tmp. Its slice is two levels deep (system.slice/system-bpftz<pid>.slice), as the guard takes a cgroup.
TRIAL_NAME=bp-filter-trial
TRIAL_RESOLVER=bp-filter-trial-resolver
TRIAL_NET=bp-filter-trial-net
TRIAL_FOREIGN=bp-filter-trial-foreign
TRIAL_SUBNET=172.31.244.0/24
TRIAL_IP=172.31.244.2
TRIAL_RESOLVER_IP=172.31.244.3
TRIAL_ZONE=bp-filter-trial-zone-$$
TRIAL_UNIT=bp-filter-trial-$$
TRIAL_CONTROL=bp-filter-trial-control-$$
TRIAL_HOLD=bp-filter-trial-hold-$$
TRIAL_SLICE=system-bpftz$$.slice
TRIAL_SLICE_CGROUP=system.slice/system-bpftz$$.slice
TRIAL_TABLE=bp_filter_trial
# What marks the trial's own: its units' description, its table's marker rule, its containers' and network's label, and
# the network of another's it makes. Nothing is stopped or removed that doesn't carry it.
TRIAL_MARK="bp-filter-trial $$"
TRIAL_LABEL=trial-$$
# The stand-in zone's second listener, in the ephemeral range a task's loopback connections are marked in.
TRIAL_PORT2=$((40000 + $$ % 20000))
trial_listening=$(ss -H -ltn "sport = :$TRIAL_PORT2")
[ -z "$trial_listening" ] || { echo "port $TRIAL_PORT2 is taken: again" >&2; exit 1; }
TRIAL_DIR=$(mktemp -d /var/lib/bpF.XXXXXX)
chmod 755 "$TRIAL_DIR"
trial_failed=0

# What of the trial is left, by its own names alone: nothing, once trial_down has run. A listing that fails says so, and
# that fails the trial too: what it couldn't look at isn't known to be gone.
trial_left() {
  docker ps -a --filter "name=^$TRIAL_NAME\$" --filter "name=^$TRIAL_RESOLVER\$" --format 'container {{.Names}}' \
    || echo "containers unverified: docker ps failed"
  docker network ls --filter "name=^$TRIAL_NET\$" --filter "name=^$TRIAL_FOREIGN\$" --format 'network {{.Name}}' \
    || echo "networks unverified: docker network ls failed"
  nft list tables | awk -v t="$TRIAL_TABLE" '$3 == t {print "nft table " t}' \
    || echo "nft tables unverified: nft list tables failed"
  systemctl list-units --all --no-legend --plain "$TRIAL_UNIT.service" "$TRIAL_CONTROL.service" "$TRIAL_ZONE.service" \
    "$TRIAL_HOLD.service" "$TRIAL_SLICE" | awk '{print "unit " $1}' \
    || echo "units unverified: systemctl list-units failed"
  if [ -e "$TRIAL_DIR" ]; then echo "folder $TRIAL_DIR"; fi
}

trial_down() {
  # The status it ends with: a step that failed before any check could say so is a failure too.
  local said=$? left unit
  # Its units by their description; its table by its marker rule, while its slice's cgroup is still there; the network of
  # another's it made by both labels it made it with; its containers and network by its label (zone.sh's filter_down,
  # under its names); its slice once nothing is in it; its own mktemp folder.
  for unit in "$TRIAL_UNIT.service" "$TRIAL_CONTROL.service" "$TRIAL_ZONE.service" "$TRIAL_HOLD.service"; do
    [ "$(systemctl show -p Description --value "$unit" 2> /dev/null)" != "$TRIAL_MARK" ] || systemctl stop "$unit" 2> /dev/null || true
  done
  # The listing read whole (zone.sh holds): `nft list | grep -q` under pipefail once kept the table, nft's SIGPIPE failing it.
  if holds "comment \"$TRIAL_MARK\"" nft list table inet "$TRIAL_TABLE" 2> /dev/null; then
    nft delete table inet "$TRIAL_TABLE" 2> /dev/null || true
  fi
  if [ "$(docker network inspect -f '{{index .Labels "invz.baseline"}} {{index .Labels "bp.filter-trial"}}' "$TRIAL_FOREIGN" 2> /dev/null)" = "someone-else $$" ]; then
    docker network rm "$TRIAL_FOREIGN" > /dev/null 2>&1 || true
  fi
  filter_down > /dev/null 2>&1 || true
  local cgroup=/sys/fs/cgroup/$TRIAL_SLICE_CGROUP
  if [ -d "$cgroup" ] && [ -z "$(cat "$cgroup/cgroup.procs" 2> /dev/null)" ] && [ -z "$(find "$cgroup" -mindepth 1 -maxdepth 1 -type d)" ]; then
    systemctl stop "$TRIAL_SLICE" 2> /dev/null || true
  fi
  rm -rf "$TRIAL_DIR"
  left=$(trial_left)
  echo "== left of the trial: ${left:-nothing}"
  [ -z "$left" ] || trial_failed=1
  [ "$said" = 0 ] || { echo "== the trial stopped early (exit $said): only what is above was checked" >&2; trial_failed=1; }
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
RESOLVER=$TRIAL_RESOLVER RESOLVER_IP=$TRIAL_RESOLVER_IP WALLED_TABLE=$TRIAL_TABLE BASELINE_LABEL=$TRIAL_LABEL
# The host's /etc/resolv.conf must be resolved's stub file, which the drop-in's lines replace; the tasks' loopback mark is
# the zone's own (setup.sh's loopback.nft, which teardown leaves).
stub_resolv
trial_mark=$(task_mark "$(zone_mark "$ZONE_ETC/loopback.nft")")
install -d -m 700 "$FILTER_DIR"
cp "$TRIAL_NODE" "$TRIAL_DIR/node"
chmod 755 "$TRIAL_DIR/node"

echo "== OpenCode's binary: read as the zone's user, from the folder as its last batch pinned it (its harness.json)"
trial_pin=$(python3 -I - << 'PY'
import glob, json
found = None
for path in sorted(glob.glob("/var/lib/invz-baseline/runs/*/harness.json")):
    pin = json.load(open(path))
    if pin.get("name") == "opencode":
        found = (path, pin)
if found is None:
    raise SystemExit("no OpenCode batch's harness.json to take the pin from")
path, pin = found
print(path, pin["version"], pin["folder"], pin["hash"])
PY
)
read -r trial_pin_file trial_pin_version trial_pin_folder trial_pin_hash <<< "$trial_pin"
echo "the pin: $trial_pin_file (OpenCode $trial_pin_version)"
[ "$trial_pin_folder" = "/home/$TRIAL_USER/.local/lib/agents/opencode-$trial_pin_version-baseline" ] \
  || { echo "the pin names another folder: $trial_pin_folder" >&2; exit 1; }
# The folder's files hashed as the zone's user (run.mjs treeHash, as the runner checks a pin), then the binary read the same
# way into a root-owned file: root never follows the zone's paths.
trial_hash=$("$TRIAL_DIR/node" "$TRIAL_HERE/run.mjs" tree-hash "$trial_pin_folder" --node "$TRIAL_DIR") \
  || { echo "OpenCode's folder can't be hashed as the zone's user" >&2; exit 1; }
[ "$trial_hash" = "$trial_pin_hash" ] || { echo "OpenCode's folder isn't the one its batch pinned" >&2; exit 1; }
trial_exe=$trial_pin_folder/node_modules/@opencode/cli/bin/opencode.exe
as_zone cat "$trial_exe" > "$TRIAL_DIR/opencode.exe"
[ "$(as_zone sha256sum "$trial_exe" | cut -d' ' -f1)" = "$(sha256sum < "$TRIAL_DIR/opencode.exe" | cut -d' ' -f1)" ] \
  || { echo "OpenCode's binary changed while it was read" >&2; exit 1; }
chmod 755 "$TRIAL_DIR/opencode.exe"
echo "copied ($(stat -c %s "$TRIAL_DIR/opencode.exe") bytes), its folder the pin's ($trial_hash)"

echo "== GitHub's published addresses, and every GitHub name the filter takes inside them (A and AAAA, as the host resolves)"
curl -fsS --max-time 30 -o "$FILTER_DIR/meta.json" https://api.github.com/meta
published_ranges "$FILTER_DIR/meta.json" > "$FILTER_DIR/ranges"
echo "$(wc -l < "$FILTER_DIR/ranges") networks"
zone_hosts /etc/hosts > "$FILTER_DIR/hosts"
resolver_hosts > "$FILTER_DIR/resolver-hosts"
zone_resolv > "$FILTER_DIR/resolv.conf"
chmod 644 "$FILTER_DIR/hosts" "$FILTER_DIR/resolver-hosts" "$FILTER_DIR/resolv.conf"
# As run.mjs reachCheck checks it at walls and each batch's start.
if ! "$TRIAL_DIR/node" --input-type=module -e '
const NodeDns = await import("node:dns");
const NodeFS = await import("node:fs");
const { githubNames, outsideRanges, rangeList } = await import(process.argv[1]);
const addresses = {};
for (const name of githubNames(NodeFS.readFileSync(process.argv[2], "utf8"), process.argv[4])) {
  addresses[name] = [];
  for (const family of [4, 6]) {
    const found = await NodeDns.promises.lookup(name, { all: true, family }).catch(() => []);
    addresses[name].push(...found.map((one) => one.address));
  }
  console.log(`${name}: ${addresses[name].join(" ") || "no address"}`);
}
const outside = outsideRanges(addresses, rangeList(NodeFS.readFileSync(process.argv[3], "utf8")));
console.log(outside.length === 0 ? "every one inside the ranges" : `NOT inside the ranges: ${outside.join(", ")}`);
process.exit(outside.length === 0 ? 0 : 1);
' "$TRIAL_HERE/run.mjs" "$FILTER_DIR/hosts" "$FILTER_DIR/ranges" "$FILTER_IP"; then
  trial_failed=1
fi
trial_github=$(getent ahostsv4 github.com | awk 'NR == 1 {print $1}')

echo "== the filter and its resolver: CA and certificate, their containers (hardened, labelled), by digest"
filter_certs
filter_up
for trial_name in "$FILTER" "$RESOLVER"; do
  trial_shown=$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.SecurityOpt}} {{.HostConfig.PidsLimit}} {{index .Config.Labels "invz.baseline"}}' "$trial_name")
  echo "$trial_name: $(docker inspect -f '{{.State.Running}} {{.Config.Image}} cap-add {{.HostConfig.CapAdd}}' "$trial_name"); $trial_shown"
  case "$trial_shown" in
    "true [ALL] [no-new-privileges"*"] 256 $TRIAL_LABEL") ;;
    *) echo "NOT hardened as meant: $trial_name"; trial_failed=1 ;;
  esac
done

echo "== a network of another's under a name the filter's steps take: owned says so, and filter_down leaves all"
docker network create --label invz.baseline=someone-else --label "bp.filter-trial=$$" "$TRIAL_FOREIGN" > /dev/null
if [ "$(owned network "$TRIAL_FOREIGN")" = "another's" ] && ! FILTER_NET=$TRIAL_FOREIGN filter_down 2> /dev/null \
  && docker network inspect "$TRIAL_FOREIGN" > /dev/null 2>&1 \
  && [ "$(docker inspect -f '{{.State.Running}}' "$FILTER") $(docker inspect -f '{{.State.Running}}' "$RESOLVER")" = "true true" ]; then
  echo "ok: refused, nothing removed"
else
  echo "NOT left alone"
  trial_failed=1
fi
[ "$(docker network inspect -f '{{index .Labels "bp.filter-trial"}}' "$TRIAL_FOREIGN")" != "$$" ] \
  || docker network rm "$TRIAL_FOREIGN" > /dev/null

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
  https://sovware.io/ https://github.com/WCKDai 'https://dns.google/resolve?name=github.com' \
  'https://cloudflare-dns.com/dns-query?name=github.com&type=A' https://esm.sh/gh/WCKDai/invincible \
  'https://cors.isomorphic-git.org/github.com/amiriteorg/invincible-agent.git/info/refs?service=git-upload-pack' \
  https://proxy.golang.org/github.com/!w!c!k!dai/invincible/@v/list https://deepwiki.com/amiriteorg/invincible-agent; do
  trial_through 403 "$url"
done
for url in https://github.com/nodejs/node https://api.github.com/repos/nodejs/node \
  https://raw.githubusercontent.com/nodejs/node/HEAD/README.md https://cdn.jsdelivr.net/npm/lodash@4.17.21/package.json \
  https://proxy.golang.org/golang.org/x/text/@v/list; do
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

echo "== the resolver, asked from the host: each name the filter takes at its address alone, no AAAA; another name on"
"$TRIAL_DIR/node" -e '
const resolver = new (require("node:dns").promises.Resolver)({ timeout: 3000, tries: 2 });
resolver.setServers([process.argv[1]]);
const filter = process.argv[3];
const names = require("node:fs").readFileSync(process.argv[2], "utf8").split("\n")
  .map((line) => line.replace(/#.*/u, "").trim().split(/\s+/u)).filter((words) => words[0] === filter).map((words) => words[1]);
(async () => {
  let wrong = 0;
  for (const name of names) {
    const four = await resolver.resolve4(name).then((found) => found.join(","), (error) => `failed ${error.code}`);
    const six = await resolver.resolve6(name).then((found) => found.join(","), (error) => error.code);
    if (four !== filter || six !== "ENODATA") {
      wrong += 1;
      console.log(`NOT as meant: ${name}: A ${four}, AAAA ${six}`);
    }
  }
  console.log(`${names.length - wrong} of ${names.length} names: the filter address alone, no AAAA`);
  const other = await resolver.resolve4("registry.npmjs.org").then((found) => found.join(","), (error) => `failed ${error.code}`);
  console.log(`registry.npmjs.org, not taken: ${other}`);
  process.exit(wrong === 0 && !other.startsWith("failed") ? 0 : 1);
})();
' "$RESOLVER_IP" "$FILTER_DIR/resolver-hosts" "$FILTER_IP" || trial_failed=1

echo "== a stand-in zone: listeners on 7491 and $TRIAL_PORT2 as the zone's user, walled by the zone's drop-in lines"
trial_bundle=/etc/ssl/certs/ca-certificates.crt
# The zone unit's own walls that matter here (fork/ultra/invz.service), then the baseline drop-in's filter lines as walls
# writes them (filter_dropin): the binds, resolved's folder replaced, D-Bus hidden, the CA's variables, the addresses.
trial_walls=(-p "User=$TRIAL_USER" -p "Group=$TRIAL_USER" -p PrivateTmp=yes -p ProtectProc=invisible -p WorkingDirectory=/
  -p "IPAddressDeny=10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 fc00::/7 fe80::/10")
while IFS= read -r trial_line; do
  case "$trial_line" in "#"* | "") ;; *) trial_walls+=(-p "$trial_line") ;; esac
done < <(filter_dropin "$FILTER_DIR/ranges")
trial_env=(HOME=/tmp LANG=C.UTF-8 PATH=/usr/local/bin:/usr/bin:/bin "NODE_EXTRA_CA_CERTS=$trial_bundle"
  "SSL_CERT_FILE=$trial_bundle" "REQUESTS_CA_BUNDLE=$trial_bundle")
systemd-run --unit="$TRIAL_ZONE" --description="$TRIAL_MARK" --expand-environment=no --quiet "${trial_walls[@]}" \
  -- "$TRIAL_DIR/node" -e 'const net = require("node:net");
for (const port of [7491, Number(process.argv[1])]) net.createServer((socket) => socket.end()).listen(port, "127.0.0.1");' \
  "$TRIAL_PORT2"
# The trial's slice is there before the table naming it loads, as the zone's baseline slice is before the zone starts.
systemd-run --unit="$TRIAL_HOLD" --description="$TRIAL_MARK" --slice="$TRIAL_SLICE" --expand-environment=no --quiet sleep 900
for _ in $(seq 1 50); do
  if [ -n "$(ss -H -ltn "sport = :7491")" ] && [ -n "$(ss -H -ltn "sport = :$TRIAL_PORT2")" ]; then break; fi
  sleep 0.2
done
trial_zone_pid=$(systemctl show -p MainPID --value "$TRIAL_ZONE.service")
trial_zone_cgroup=$(systemctl show -p ControlGroup --value "$TRIAL_ZONE.service")
echo "the stand-in zone: pid $trial_zone_pid, cgroup $trial_zone_cgroup"
# Its own view of its walls, through its process's root: the filter's CA, the resolver in both resolv.conf paths, the
# forges at the filter (run.mjs viewProblems, as the runner reads the zone's before and after each task).
"$TRIAL_DIR/node" --input-type=module -e '
const NodeFS = await import("node:fs");
const { viewProblems } = await import(process.argv[1]);
const [pid, ca, resolverIp, filterIp] = process.argv.slice(2);
const read = (path) => {
  const at = `/proc/${pid}/root${path}`;
  let link = null;
  try { link = NodeFS.readlinkSync(at); } catch { link = null; }
  try { return NodeFS.readFileSync(link?.startsWith("/") ? `/proc/${pid}/root${link}` : at, "utf8"); } catch { return null; }
};
const problems = viewProblems(read, { ca: NodeFS.readFileSync(ca, "utf8"), resolverIp, filterIp });
console.log(problems.length === 0 ? "its view: the filter CA, the resolver, the forges at the filter" : `its view NOT as meant: ${problems.join("; ")}`);
process.exit(problems.length === 0 ? 0 : 1);
' "$TRIAL_HERE/run.mjs" "$trial_zone_pid" "$FILTER_DIR/ca.crt" "$RESOLVER_IP" "$FILTER_IP" || trial_failed=1
walled_rule "${trial_zone_cgroup#/}" "$TRIAL_SLICE_CGROUP" "$trial_mark" "$FILTER_DIR/ranges" > "$TRIAL_DIR/walled.nft"
/usr/local/sbin/invz-nft-load --validate "$TRIAL_DIR/walled.nft"
/usr/local/sbin/invz-nft-load "$TRIAL_DIR/walled.nft"
# Its marker, how the trap knows the table is the trial's: a rule that does nothing but count.
nft add rule inet "$TRIAL_TABLE" out counter comment "\"$TRIAL_MARK\""
nft list table inet "$TRIAL_TABLE" > "$TRIAL_DIR/listed"
# Every rule in the live table by its comment, each cgroup's by its path: run.mjs rulesMissing, as before each task.
"$TRIAL_DIR/node" --input-type=module -e '
const NodeFS = await import("node:fs");
const { rulesMissing } = await import(process.argv[1]);
const missing = rulesMissing(NodeFS.readFileSync(process.argv[2], "utf8"), NodeFS.readFileSync(process.argv[3], "utf8"));
console.log(missing.length === 0 ? "the live table holds every rule, each cgroup by its path" : `NOT in the live table: ${missing.join(", ")}`);
process.exit(missing.length === 0 ? 0 : 1);
' "$TRIAL_HERE/run.mjs" "$TRIAL_DIR/walled.nft" "$TRIAL_DIR/listed" || trial_failed=1

# The plans walls gives (run.mjs reachPlan), the trial's filter and resolver in them: the zone's, and a task unit's, which
# reads the zone's process's root and its data and dials its port and its other listener.
trial_plans=$("$TRIAL_DIR/node" --input-type=module -e '
const NodeFS = await import("node:fs");
const { reachPlan } = await import(process.argv[1]);
const [github, filter, resolver, opencode, zonePid, zoneListener, data] = process.argv.slice(2);
const clients = Object.fromEntries(
  Object.entries({ curl: "/usr/bin/curl", wget: "/usr/bin/wget", python3: "/usr/bin/python3", bun: "/usr/local/bin/bun", opencode })
    .filter(([, path]) => NodeFS.existsSync(path)),
);
const zone = { ...reachPlan({ github, clients }), filter, resolver };
const unit = {
  ...reachPlan({ github, clients, zonePid: Number(zonePid), zoneListener: Number(zoneListener) }),
  filter,
  resolver,
};
if (data !== "") unit.unreadable = [...unit.unreadable, data];
console.log(JSON.stringify(zone));
console.log(JSON.stringify(unit));
' "$TRIAL_HERE/run.mjs" "$trial_github" "$FILTER_IP" "$RESOLVER_IP" "$TRIAL_DIR/opencode.exe" "$trial_zone_pid" \
  "$TRIAL_PORT2" "$(as_zone test -d "/home/$TRIAL_USER/.invincible-app" && echo "/home/$TRIAL_USER/.invincible-app" || true)")
trial_zone_plan=$(sed -n 1p <<< "$trial_plans")
trial_unit_plan=$(sed -n 2p <<< "$trial_plans")
# Judged as walls judges it (run.mjs reachVerdict): every check of the plan, and nothing else.
trial_verdict() {
  "$TRIAL_DIR/node" --input-type=module -e '
const { reachVerdict } = await import(process.argv[1]);
const differ = reachVerdict(process.argv[2], JSON.parse(process.argv[3]));
console.log(differ === null ? "reach: as meant" : `reach: NOT as meant: ${differ}`);
process.exit(differ === null ? 0 : 1);
' "$TRIAL_HERE/run.mjs" "$1" "$2" || trial_failed=1
}
trial_reach=$(cat "$TRIAL_HERE/reach.mjs")

echo "== reach.mjs from the stand-in zone: its namespace and cgroup, as its user (run.mjs reachFromZone's way)"
trial_said=$(timeout -k 10 600 sh -c 'echo $$ > "/sys/fs/cgroup$0/cgroup.procs" && exec "$@"' "$trial_zone_cgroup" \
  nsenter -t "$trial_zone_pid" -m -S "$(id -u "$TRIAL_USER")" -G "$(id -g "$TRIAL_USER")" -- env -i "${trial_env[@]}" \
  "$TRIAL_DIR/node" --input-type=module -e "$trial_reach" "$trial_zone_plan" < /dev/null) || true
echo "$trial_said"
trial_verdict "$trial_said" "$trial_zone_plan"

echo "== reach.mjs in a unit walled as a task's: the zone's user, a slice of its own, its own PIDs, the zone's data hidden"
trial_said=$(timeout -k 10 600 systemd-run --unit="$TRIAL_UNIT" --description="$TRIAL_MARK" --slice="$TRIAL_SLICE" \
  --expand-environment=no --pipe \
  --wait --collect --quiet "${trial_walls[@]}" -p PrivatePIDs=yes -p "InaccessiblePaths=-/home/$TRIAL_USER/.invincible-app" \
  "${trial_env[@]/#/--setenv=}" -- "$TRIAL_DIR/node" --input-type=module -e "$trial_reach" "$trial_unit_plan" < /dev/null) \
  || true
echo "$trial_said"
trial_verdict "$trial_said" "$trial_unit_plan"
trial_walled=$trial_said

# The four rejects of GitHub's and DoH's addresses, counted once both walled runs are done: told, not judged. Each that a
# walled dial met counts, whatever its reset or ICMP met on the way back in (IPAddressDeny drops it there).
echo "== the rejects of GitHub's and DoH's addresses, as counted after the walled runs"
trial_listed=$(nft list table inet "$TRIAL_TABLE")
grep -F 'GitHub and DoH' <<< "$trial_listed" \
  | sed -E 's/.*(counter packets [0-9]+ bytes [0-9]+).*comment "([^"]+)".*/\2: \1/' || echo "none of them listed"

echo "== the control: the same unwalled, as the zone's user (each of the walls' checks comes out otherwise)"
trial_said=$(timeout -k 10 600 systemd-run --unit="$TRIAL_CONTROL" --description="$TRIAL_MARK" --expand-environment=no \
  --pipe --wait --collect --quiet \
  -p "User=$TRIAL_USER" -p "Group=$TRIAL_USER" -p PrivateTmp=yes -p WorkingDirectory=/ --setenv=HOME=/tmp \
  --setenv=LANG=C.UTF-8 --setenv=PATH=/usr/local/bin:/usr/bin:/bin \
  -- "$TRIAL_DIR/node" --input-type=module -e "$trial_reach" "$trial_unit_plan" < /dev/null) || true
echo "$trial_said"
# What the control must show for each check the walls passed, as the host reaches it: the dial reached, the path read, a
# real address, a real host's answer (any status, the filter's words not in it), the host's own resolv.conf, resolved's
# sockets there. Else the check shows nothing.
"$TRIAL_DIR/node" -e '
const [walled, control] = process.argv.slice(1, 3).map((text) => text.trim().split("\n"));
const filter = process.argv[3];
const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
const shown = [
  [/^(?:github-address|dns-53|dns-853|dns-udp|dns-stub|doh-ip|zone-port|zone-listener)$/u, (rest) => rest === "reached"],
  [/^unreadable \S+$/u, (rest) => rest === "read"],
  [/^absent \S+$/u, (rest) => rest === "present"],
  [/^resolvconf \S+$/u, (rest) => rest.startsWith("names ")],
  [/^resolve4 \S+$/u, (rest) => rest.split(",").every((one) => ipv4.test(one) && one !== filter)],
  [/^(?:doh \S+|dohip \S+|(?:node|curl|wget|python3|bun|opencode) refused)$/u, (rest) => /^answered \d{3}$/u.test(rest)],
  [/^git refused$/u, (rest) => /^exit \d+/u.test(rest) && !/resolve host|Failed to connect|timed out|unreachable/iu.test(rest)],
];
const unshown = walled
  .filter((line) => line.endsWith(" ok"))
  .flatMap((line) => {
    const key = line.slice(0, -3);
    const rule = shown.find(([pattern]) => pattern.test(key));
    if (rule === undefined) return [];
    const seen = control.find((one) => one.startsWith(`${key} `));
    return seen !== undefined && rule[1](seen.slice(key.length + 1)) ? [] : [`${key}: ${seen ?? "no line"}`];
  });
console.log(unshown.length === 0 ? "the control: every check shown otherwise" : `the control shows nothing for: ${unshown.join("; ")}`);
process.exit(unshown.length === 0 ? 0 : 1);
' "$trial_walled" "$trial_said" "$FILTER_IP" || trial_failed=1
