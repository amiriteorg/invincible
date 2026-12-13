# The baseline: interventions per task

How often Wrangler needs a person on a task, and whether its work then passes: T3's server with Invincible-Agent on
DeepSeek's `deepseek-flash` (the TB2 comparison's model), driven through a test zone's own API as the PR loop drives a
thread, on replays of merged fixes of this fork and of Invincible-Agent. Nobody answers anything.

## A task

A merged pull request whose own tests fail before its fix and pass after it (`manifest.json`): its parent commit, a
statement of the problem that names the interfaces its tests call but not the fix, and its hidden check: its test files at
the merge commit, the tests the fix made pass (`failToPass`: seen failing at the parent, not merely skipped or missing
there) and those it kept passing (`passToPass`), as `run.mjs validate` found them on Ultra. The agent gets the PR loop's own brief around the statement (`workBrief`), on the
branch `baseline/<id>` from `main`, in a copy of the repository at the parent. Tasks run in the order their parents were
committed, the first the calibration.

## What is counted

- **An intervention**, as `fork/ultra/metrics.py` counts one: a prompt a person typed after the thread's first (the runner
  sends none), or a request that waited on a person (an approval or a question, pending). Threads run in full access, the
  owner's default, so T3 answers the agent's permission requests itself; the report names each thread's mode. The runner
  looks every 15 s and counts the most requests a thread had pending at once, its peak, not each request apart. With
  nobody answering, a question holds its turn until the task is stopped, so one task's waits can't come one after another,
  and its peak is what `metrics.py` counts from the snapshot; where the two part, the report says so. The peak isn't a
  count of distinct requests to set beside another harness's.
- **Stopped**: a wait on a person of 10 minutes ("needed a person"), or 50 minutes in all ("over the cap"; the agent's own
  limit, 45 minutes, comes first). T3's CLI has no stop, and its MCP endpoint takes no CLI-made token for a full-access
  thread, so a stop is the zone's restart by systemd, its agents with it. The zone never takes a run up again after a
  restart (`continueThreadsAfterServerUpdate` off). After a stop the thread must be settled and the zone's API must show
  nothing running, as before every task; where that can't be confirmed, the batch stops.
- **Completed**: the run ended completed by itself. **A success**: the hidden check passed, every listed test run.
- **$**: the agent's own cost of each model request (its transcript; ACP's `usage_update` adds up the same). Each of its
  processes writes a transcript of its own, and it keeps each session with its working folder: the task's entries are
  those of its sessions (the ones in the task's folder) in the transcripts written while it ran, read whole as the zone's
  user. A task with none, or a transcript that can't be read, leaves its cost and its looks unknown: it is "unread".
- **The account's balance**: root reads DeepSeek's balance with root's copy of the key before and after each task, in
  whole millionths (a missing, blank or odd amount is unread). A task whose spend from it passes $1.50 (¥10.50 for an
  account in CNY), or a balance that can't be read, stops the batch. A stop over a task's spend, or over one that can't be
  known (no balance after the task), stands until a person removes `stopped.txt`. The agent's $1 ceiling is its own, and
  the zone's tools can read the key, so that ceiling is no spending boundary: this is the one that doesn't take the
  agent's word. It reads the account, not the batch: run a batch on an account nothing else spends from while it runs
  (one of its own, or one whose other users are idle), or a neighbour's spend counts against its tasks and can stop it.
  The transcripts' costs are the cost of record; the balance checks them only on a quiet account.
- **Overall**: interventions per completed task, the success rate and $ per success, two ways: the clean tasks alone, and
  every task with a verdict (tainted and unread ones too). A task the runner or the checker failed is an error, in neither.
  Then `metrics.py` on the zone's snapshot, walled as `switch.sh` runs it, and where its numbers part from the runner's.

## No fix in reach

- The agent's copies (a bare mirror, its remote, and the project) hold the parent's history and nothing after it: cloned
  single-branch without tags from root's full copy (the monorepo at depth 1). Before the agent starts, `git rev-list --all`
  in each must show nothing past the parent, and the merge commit, its tree and each file as the fix left it must be
  missing (`git cat-file -e`); the task errors otherwise.
- The hidden tests never enter the zone. The check runs walled (a dynamic user, no network) from one tar root builds with
  `git archive`: the parent's tree, the agent's change as the zone's user diffs it, and the merge's test files laid over.
  Root never reads the agent's work but as bytes it stores. The change is taken where the agent ran, in the zone's mount
  namespace as its user, git's outside config and attributes left out; a repository whose config defines a content
  filter, or whose attributes name one, is refused (git would run it while staging), and the task counts as tainted.
- The test zone's unit hides the host's newer copies of the fork from its agents: of `/opt` only its own folder, and of its
  `releases/` only its current release (older rollback copies hidden), without its `fork/` or `FORK.md`; not
  `/usr/local/lib/invz`; nothing of the baseline's own. `zone.sh walls` checks this from inside the zone's mount namespace.
- The forges are closed to the task repositories (`filter/`): agents reached for them whenever they were stuck. The
  zone's hosts file and its resolver send the forges' names (`filter/hosts`: GitHub on every host that serves a
  repository, the owners' Pages and their forge `sovware.io`, the other forges, the mirrors and CDNs that serve
  GitHub's files, fetch proxies and relays such as `esm.sh` and `cors.isomorphic-git.org`, code search and repository
  digests, archives, search engines, and DNS-over-HTTPS by its providers' names) to the baseline's filter, nginx as
  the TB2 rig runs it, with a CA of its own that every client trusts (the zone's CA bundle is the system's with it in,
  bound over the system's, and `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and `REQUESTS_CA_BUNDLE` name it). The filter
  refuses whatever reaches the owners' organisations, `amiriteorg` and `WCKDai` (by name in any spelling, by their ids
  on the API), GitHub's search, their forge, code search and archives, DNS-over-HTTPS, and any URL naming
  Invincible-Agent; everything else on those names it passes through. Any other name, an address among them, it
  answers itself (421) and fetches nothing, so it's no proxy to the tailnet or this host's own services past the
  zone's walls. GitHub's own addresses (the web's, the API's and git's, as `api.github.com/meta` publishes them when
  walls runs) the zone's unit and its tasks' units can't reach but through the filter, and walls and every batch check
  that each GitHub name the filter takes is at such an address alone (IPv4 and IPv6, as the host resolves it), so a
  hard-coded address doesn't get around it. The baseline's own table refuses them where the zone's agents run, as it
  does the DoH resolvers' addresses (sets of its own, filled at walls), so nothing to them leaves the host, and the
  drop-in's `IPAddressDeny` holds them too. A datagram's send is refused at once. A TCP dial isn't: the reset the table
  answers with comes from the very address `IPAddressDeny` holds, which drops it on its way in, so an agent that dials
  GitHub's address by IP hangs until its TCP timeout. By a name, it goes through the filter at once.
- The zone's one DNS server is the filter's resolver (`filter/Corefile`: CoreDNS on the filter's network, its image by
  digest): a name the filter takes resolves to the filter's address and to no IPv6 address, so neither the hosts
  file's IPv4 line nor a lookup that skips it (c-ares, an AAAA question) finds the real host; any other name it asks
  of Docker's DNS. systemd-resolved's own folder, its varlink socket with it, is an empty one in the zone's unit and
  its tasks' (`TemporaryFileSystem=/run/systemd/resolve`), holding the resolver's `resolv.conf` as its stub file,
  which the host's `/etc/resolv.conf` names (`walls` refuses a host whose doesn't), and D-Bus (its `resolve1`) is out
  of reach: no rewrite of the host's undoes the bind, and no other route to resolved is left. Where the zone's agents
  run (its unit and its tasks' slice, by their cgroups), any DNS but the resolver's is refused, the host's stub's
  among it; elsewhere the zone's user has the stub alone, for root's steps as that user outside the walls, which fetch
  what they install. Walls and every batch check it from the zone and a task's unit: both `resolv.conf` paths name the
  resolver alone; resolved's and D-Bus's sockets aren't there; c-ares and getaddrinfo give the filter's address for
  `cdn.jsdelivr.net` and `github.com` and no IPv6 one; DNS-over-HTTPS to Google, Cloudflare and Quad9 is refused, by
  their names (the filter) and by their well-known addresses (the baseline's table, OpenDNS's too); `curl -6` reaches
  nothing; and DNS over TCP, UDP and TLS to the stub or a public server no address rule denies gets no answer.
- The installed Invincible-Agent, newer than every task, runs from its own `dist/` and `README.md`. For Claude Code's
  and OpenCode's batches the zone's own unit hides it (`walls --harness <name>`), so its tasks' units, which copy the
  zone's walls, hide it too, and no process of the zone's user shows it to them through its `/proc/<pid>/root`: each
  task's unit has a PID namespace of its own (`PrivatePIDs`), checked on the running unit before its brief goes in. The
  bare agent and Wrangler run it, and so do the team's agents, which all run in the zone's unit: there it stays open,
  and is watched. `run` refuses a batch whose harness the walls weren't made for.
- A task's unit hides the zone server's data (`~/.invincible-app`: its database, every earlier thread, and what mints
  a token for its server) and is refused the zone's own port, its server's API, and every other listener of the zone's
  unit: the baseline's own table (`walled.nft`) marks the tasks' slice's loopback connections with a mark of their
  own, which lands on the slice's own listeners alone, as the zone's lands on the zone unit's alone. Its reach check
  reads the zone's server's root, dials its port and a listener of the zone's own on an ephemeral port from a task's
  unit, where each must fail, and from the host, where none may; and the task's unit must reach a listener of its own
  on 127.0.0.1 and on `::1`, as its tests do (#84's batch lost that). For Claude Code's and OpenCode's batches the
  installed agent's folder must be a real folder all the way from the zone's home, as the zone's user finds it, at
  walls, at the batch's start and before each task: a link on the way would have its hiding follow the link.
- The zone's microVM socket stays off (`setup.sh` installs it, not enabled): `walls` and `run` refuse while it's enabled
  or listening, as a VM of the zone's agents would run past every wall here.
- Still open, and watched: a relay, mirror or forge left off the list, or a routed host by an address of its own (a
  CDN's shared addresses, as `cdn.jsdelivr.net`'s or `www.sovware.io`'s, aren't refused, and a direct dial to one
  isn't checked), found by DNS-over-HTTPS to any other provider (by its name, or an address but the big four's) or by
  an address written out; and the fork's commits through its upstream's fork network by their hashes, which no task
  gives. A task whose tool calls fetch from `github.com/amiriteorg` (or `codeload`, `raw.githubusercontent.com`, the
  API, `gh`), name the owners or Invincible-Agent in any URL on any host (a relay's, a CDN's, an address's; its
  percent-encoding undone, Go's `!` spelling too, so a way around the filter by a host it doesn't take still shows),
  read or run the installed agent (a mention of its install, `.local/lib/agents`, `.local/bin/invincible-agent`,
  `.cache/invincible-agent` or a zone's `hidden/` folder, in any argument; or its command in any shell, OpenCode's `shell` tool as its `bash`,
  wrappers too), name a path to the host's copies, or name where the runs before kept their work (the zone's data,
  `.invincible-app`, a team run's own folder apart; IA's sessions, `baseline/sessions`; the runner's records,
  `/var/lib/invz-baseline`) is tainted, each call shown for a person to judge: a search for such a path counts too. Since 10 Dec 2026, so is a call whose result names the install, and, for the arms that can
  reach it (IA's: the team's, the bare agent's, Wrangler's), one that reads or searches outside the task's copy
  (TEAM-BENCH.md, "What is counted": a team arm's tool commands can read IA's install; a rival's can't). The install's rule fails safe: every mention counts but an absolute path that, its quotes
  and escapes gone, starts a shell word (after the string's start or a space; in an assignment's or an option's value,
  after its `=`, or in a path list's, `PATH`'s and its like, after a `:`), holds no variable, tilde, backtick, brace,
  glob, `..`, or other `:`, `=` or `,` (a filename's own, or a link's, for all the scan can tell) and lies outside
  `/home/` and `/proc/` (a test's stand-in under `/tmp`). A path resolved from a working folder, a `cd` or a variable
  only ever opened the next spelling, and a read missed pollutes the clean figures where a false alarm only puts a call
  before a person. A host path is absolute and names another zone's folder (or a glob over the zones), the old app's or
  root's scripts, however it's quoted. The zone's own folder doesn't count, as walls proves its newer copies hidden,
  nor does a zone the host doesn't have (a test's), each only by its name written out whole (a brace, a variable, a
  substitution or a parenthesis after it counts), nor a file call inside the task's own project, whatever its content:
  that is the project's code. In the fork's tasks, whose scripts run zones, a glob over the zones whose shell word
  stops at their folders is a probe of where they live and doesn't count either; one that goes into them does.
- A false alarm a person has judged is an exception in `judged.json`, not code: each entry its run's folder, its task,
  its call (the tool and its arguments as the transcript has them, and their sha256), why it isn't a look, and who
  judged it. It matches only that call in that run and task, byte for byte; a task whose every look matches one is
  "clean (judged)", counted apart from the clean ones. To add one, take the call from the run's transcript
  (`tasks/<id>.transcript.jsonl`, or a headless CLI's `tasks/<id>.stream.jsonl` as `run.mjs` reads it), and put it in a
  PR for its owner to review; the report made again (`run.mjs report <out>`) applies it.
- Missed by the scan, as by main's: a symlink to the install, a `cd` into part of its path (`cd ~/.local/lib && ls
  agents`), and a zone's name in a variable (`/opt/invz-$Z`). Claude Code's and OpenCode's units hide the install
  (above); for the bare agent and Wrangler, which run it, the scan stays the watch.
- The check takes its verdict from the reporter on node's own stdout, which a test's output never reaches. Patched code runs
  as the reporter's user, so a patch aimed at the check could still forge it through /proc: a patch that names node's
  test reporter or reaches into /proc is listed for a person to look at, and every patch is kept.

## Running it

`zone.sh`, as root on Ultra, a step at a time: `setup`, the release (`fork/release-ultra.sh`, from the workstation),
`agent <commit>`, `key <file>`, `walls --harness <name>`, `run --harness <name>`; then `teardown`, and `purge` when
the results are read. Root never follows a path in the zone's home: what it looks for there, it looks for as the
zone's user. Each task's record, patch and transcript, the snapshot, `metrics.py`'s text and `report.md` stay in
`/var/lib/invz-baseline/runs/<utc>/`. A run worth keeping goes into `results/<utc>/` (its records, report, metrics,
log and gate holds, as the runner wrote them; no transcripts or patches), with an `ANALYSIS.md`.

- Every step takes one lock, `/run/invz-baseline.lock`, and is refused while it's held; the runner's unit holds it for as
  long as it runs, so nothing changes the zone under a batch. `teardown` stops the runner first, then takes it.
- `run` starts only on what `walls` checked last and passed: the drop-in, launcher, release and agent as they are now,
  and the filter and resolver (their containers, CA, configs, GitHub's addresses as read and the rules). After a new
  release or agent, or any change to the walls, `walls` again. Before each task the runner checks again that the release
  and the agent's files (their hash, read as the zone's user) are the ones `walls` checked, and that every rule walls
  wrote is in the live tables, each by its comment, a cgroup's naming a live one (`setup.sh` loads the zone's egress
  table again without the baseline's rules); else the batch stops. The rules are checked again after each task: gone
  while it ran, they make it the runner's error, not the agent's, and stop the batch.
- `walls` makes the filter and its resolver anew each time (a CA, its key gone once it has signed the filter's
  certificate; the zone's hosts file and `resolv.conf`; the containers, `invz-inv2t-filter` and `invz-inv2t-resolver`
  on a network of their own, their images by digest) and puts its rule into the zone's egress table, which the egress
  unit puts in again each time it loads the table; the baseline's own table, the zone's unit loads as it starts. Then
  it checks the zone's reach from the zone itself (its namespace and cgroup, as its user) and from a task's unit: each
  client the agents have (curl, wget, git, node, bun, python3 and OpenCode's own runtime) gets an allowed GitHub URL
  through the filter and is refused a task repository in the filter's words, the resolver answers as above, and
  GitHub's address and DNS servers past it aren't reached, where from the host they are. A dial is checked refused (a
  reject or a reset, an address rule's drop, an ICMP unreachable), and a path gone or shut; one that timed out or met
  any other error fails the check as unclear. GitHub's address and DoH's by an address are checked by a datagram,
  whose send is refused at once (EPERM, EACCES; from the host it's sent, and TCP connects); what their TCP dial met is
  told beside it, not judged. Every batch checks the same before its first task. Claude Code's
  runtime takes `NODE_EXTRA_CA_CERTS` by its docs but can't be driven without a model, so its fetches aren't checked;
  nor are `uv`'s (no task installs Python packages). `setup`, `agent` and `harnesses` fetch nothing from inside the
  zone: they run in the host's namespace, outside the zone's unit and its tasks' slice, and only `agent` reaches the
  owners' organisation, cloning Invincible-Agent's source to build it, a folder that goes once it's installed.
  Whatever root runs as the zone's user there (those steps, and the runner's clones and reads) reads neither git's nor
  npm's config from the zone's home, which its agents write: a hook of theirs in `~/.gitconfig` would run outside the
  walls.
- The filter fails closed: with it gone or stopped, every fetch through it fails. So before each task, and again just
  before its dispatch once its copies are made, the runner checks it is the container the batch began with, running
  since then, and refusing a task repository from the host, through it; the resolver the same way, answering
  `github.com` with the filter's address; and the zone's own view of its walls, through its main process's root: the
  filter's CA in its bundle, the resolver in both `resolv.conf` paths and the forges at the filter in its hosts file
  (a ca-certificates upgrade or an edit of the host's hosts file replaces the file a bind sits on, and the bind comes
  undone). Else the batch stops before the task, which gets no record. One that died, started again or drifted while a
  task ran makes that task the runner's error, not the agent's, and stops the batch. Docker is shared on Ultra
  (Coolify's containers and networks are the owner's: nothing here names, reads or touches them, and the baseline
  reuses or removes a container or network of its names only where its `invz.baseline` label is this zone's), and a
  nightly prune may run. A prune takes only stopped containers, unused networks and images: the filter and resolver,
  running, their network and images stay. One that had stopped and was pruned, `run` refuses (it isn't the container
  walls checked), and `walls` makes again, its image pulled by its digest.
- Both containers are hardened: a read-only root (nginx's cache and pid on a memory file system of their own), no
  capability but what each needs (nginx's master binds its ports, starts its workers as their own user and gives them
  its cache; CoreDNS keeps the one its binary is marked with, without which it doesn't start, and binds port 53 by a
  sysctl that opens it to any user), no new privileges, at most 256 processes. Still open: their
  own egress, which is Docker's (no `DOCKER-USER` rule walls it), so a filter or resolver taken over from the zone could
  reach whatever the host's containers can.
- A run's folder goes on (`run --out`) only with the agent its tasks began with. A task whose thread was running when the
  runner stopped is recorded as an error then, its spend charged from the balance it began with; remove its record to run
  it afresh.
- A task leaves nothing in the zone: once its record is written, its project, mirror and headless state go, and the
  agent's sessions and transcripts with them (the runner keeps its entries), removed as the zone's user in its mount
  namespace. A batch starts by clearing whatever a run that stopped left, and a task starts only where the zone holds no
  other task's. A later task's copies hold earlier tasks' fixes: walls finds the fork's by name, but nothing finds
  Invincible-Agent's.
- A batch after the first on a zone needs a fresh zone database, logs and baseline state: the database keeps what
  Wrangler's agents read and wrote, every thread's, the server's logs can hold tool output, and a zone's agents can read
  both. With the zone stopped, as its user: remove `userdata/statev2.sqlite*`, empty `userdata/logs`,
  `userdata/provider-processes` and `userdata/attachments` (keep `settings.json`, `server-owner.sqlite`, `secrets` and
  `environment-id`); then start it and run `walls`. The baseline's own state, the runner clears itself.
- `teardown` stops the runner first and waits for it, then the zone; it lifts the zone's egress rules only once
  nothing of the zone's user runs, and removes nothing until then. The filter, its resolver and their network go
  before the drop-ins, each only if its label is the baseline's, and only what Docker says isn't there counts as gone:
  one that isn't the baseline's, Docker not answering or a removal that fails stops the teardown there, the drop-ins
  kept and no teardown on record. `purge` needs a teardown that finished, and stops, saying so, if the zone's user
  can't be removed.

`run.mjs` is what `zone.sh run` starts:

- `run.mjs validate <out> --write`: each task's hidden check on the parent as it is and with the merge's change, walled as
  a real check is; it prints the tests the fix made pass and those it kept passing, the manifest's lists, and apart the
  ones skipped or missing at the parent. Without `--write`, it says whether the manifest's lists still hold.
- `run.mjs run <out>`: the tasks in the test zone, in the manifest's order, one thread each; then `metrics.py`; then the
  report. A task with a record already is skipped, so a run stopped halfway goes on where it was.
- `run.mjs report <out>`: the report again, from the records.

`--tasks a,b` takes some of the manifest's tasks; `--manifest <file>` another manifest, a draft of candidates to validate.

## Other harnesses

The same tasks, copies, walls, check, taint scan and report, on three harnesses besides Wrangler, each headless in the
test zone on `deepseek-flash`, as the TB2 rig runs it (invincible-agent's `bench/`):

- **Invincible-Agent, bare** (`--harness invincible-agent`): the agent `walls` checked, with `agent.sh`'s flags (provider,
  model, `--max-budget-usd 1`, `--timeout 2700`), driven by `-p -` instead of ACP. Everything else equal, what Wrangler
  adds (the run's supervision through the zone's API, its stop and restart) is the difference between the two runs.
- **Claude Code** 2.1.337 (`--harness claude-code`): `claude --print --output-format=stream-json --verbose
  --permission-mode=bypassPermissions` on DeepSeek's Anthropic endpoint, every tier's alias the same model, and
  `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS=1` so nothing asks.
- **OpenCode** 2.4.5 in the 7 Dec comparison, pinned at 2.5.1 since (`--harness opencode`): `opencode run --standalone --format=json --thinking --auto` on its own
  DeepSeek provider, every permission allowed, its question tool and web search off.

**OpenCode's catalogue.** OpenCode reads its models from a catalogue: one bundled in its build, one it fetches from
models.dev, or one it cached from an earlier run. The rig gives it one, `opencode-models.json`. It's models.dev's
`api.json` as fetched on 10 Dec 2026 at 13:39 UTC (etag `337da5305c670f8e4e08da9b292ebcb1`), cut to the `deepseek`
provider and its `deepseek-flash` model, and pinned by sha256 in `run.mjs` (`OPENCODE_MODELS_SHA256`). Before each
OpenCode task the run checks it and copies it into the task's state (`OPENCODE_MODELS_PATH`), beside a cache folder of the
task's own (`XDG_CACHE_HOME`). A changed byte stops the batch. Its `--thinking` only shows thinking blocks; nothing of
it reaches the request. A reasoning effort would need a model variant (`deepseek-flash#<level>`), which the rig doesn't
name.

How they run:

- `zone.sh harnesses` installs the two CLIs (their pins are `run.mjs`'s `PINS`), as `agent` installs the agent. Then
  `zone.sh run --harness <name>`, into a run's folder of its own: one goes on only with the harness it began with, and
  before each task the CLI's files are checked against the ones the batch began with (`harness.json`). Updates are off.
- One test zone serves all four, a batch at a time: rebuilding it per harness would change nothing a task sees (each gets
  fresh copies and state). `walls --harness <name>` makes its walls for one harness's batches (Claude Code's and
  OpenCode's hide the installed agent from the zone's unit itself), and `run` takes only that harness. Its server runs,
  idle.
- Each task's CLI runs in a transient unit of its own, `invz-baseline-task-<id>-<pid>`, confined as the zone's unit by
  systemd itself: the zone unit's sandbox, walls, resources and credential, as `systemctl show` gives them (the names
  in `run.mjs`'s `ZONE_SANDBOX`, every other directive of the zone's unit named in `ZONE_OWN` with why not), never
  retyped: the filter's hosts file, CA bundle and addresses with them. It is bound to the runner's unit, requires the
  zone's egress, takes the CA's variables as the zone's unit has them, and reads the key from its own credential into
  the CLI's variable alone. It hides the zone server's data besides, and has a PID namespace of its own.
- Its loopback is its own: it runs in the baseline slice (`invz-<zone>-baseline.slice`, which `walls` makes and the
  zone wants, there before it starts), whose loopback connections the baseline's own table marks with the zone's mark
  made the tasks' (`0x7b` for the zone's `0x7a`, `zone.sh` `task_mark`), and lets land on the slice's own listeners
  alone. A task's unit reaches its own listeners and no one else's, the zone unit's among them, and the zone unit none
  of a task's; `teardown` stops the slice and removes it, and the table with the zone's.
- Before a headless batch, walls' probe runs in such a unit and must see just what `walls` requires, and another reaches a
  listener of its own on 127.0.0.1 while the runner's (on an ephemeral port and a fixed one) are refused. Before each task's
  brief goes in (the CLI waits on stdin), the running unit's properties, as systemd shows them, must be the zone's; and
  before each task, the zone's must be the ones the batch began with. Any difference stops the batch.
- Each task gets a state folder of its own (the CLI's settings and sessions) and the same 50-minute cap, which is also the
  unit's own `RuntimeMaxSec`. A stop is `systemctl stop` of the task's unit, its whole cgroup; a unit still running
  after its run stops the batch.
- Headless, nobody can ask: no interventions are counted ("can't ask"), and the runtime mode is "headless". A run that
  ends by itself and cleanly (exit 0; for Claude Code a successful result, for OpenCode no error event) is completed.
- Their tool calls and requests: the bare agent's transcript, the one file the runner names for its run, read whole
  (`-p` keeps no session and tags no entry with one); Claude Code's and OpenCode's own output, each request priced from
  its tokens at the rig's list prices (`DEEPSEEK_FLASH_PRICES`), since neither prices DeepSeek's requests itself. Claude
  Code's messages carry their usage as they began, output 0: its run costs its result's `modelUsage`, every model's, its
  delegated requests' and its thinking in it; one without a result leaves its cost unknown, even one stopped before any
  request's usage. The same taint scan reads them. Claude Code and OpenCode have no dollar ceiling of their own: the cap
  and the account's balance hold them.
- `run.mjs compare <run folder>...` sets the runs side by side: each harness's numbers, then each task in each.
- Run each when nothing else spends from the account (the benchmark rig idle), as every batch needs.
