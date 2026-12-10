# 6. Host git in a routed project: never open the VM's .git, rather than freeze the VM

- **Status:** Proposed (sandbox step 2b's pull request), for the orchestrator's decision. Nothing is built for either
  option until it's decided.
- **Asked:** 10 Dec 2026, by the orchestrator, after sandbox step 2b found the host's git unsound in a routed project.

## Context

ADR 5 sends a routed project's agents to its microVM, which writes the project as the zone's user: all of `.git` but
the config, hooks and info that #180's broker pins read-only. The host still runs git there: T3's own (the diff panel,
checkpoints and status, commits from the UI, a thread's `git worktree add`) and the workflows' (fetches, worktrees,
merges, pushes). Sandbox step 2b tells that git its repository as checked, runs no hook or program a config names, and
refuses what the VM could have pointed elsewhere. It found two things it can't close that way, each shown on git 2.55.0:

- **Links.** Git follows a link the VM makes in `.git`. The host's fetch overwrote the file a `FETCH_HEAD` link named;
  its commit appended a reflog line through a linked `logs/HEAD`; a linked `refs/heads` or `objects`, or an alternates
  file, had it read another repository's, which a push of a ref naming it would send.
- **The race.** Each refusal is checked before git starts, while the VM keeps writing. A loop planting and removing a
  main repository's `commondir` had 27 of 300 calls through the workflows' git read the other repository's `HEAD`.

So host git there is sound only while the VM can't write `.git`, or if it never reads what the VM wrote. 2b keeps its
refusals as defence in depth, and the gate stays shut (`client.py`'s `HOST_HARDENED` is false).

### The numbers

- **How often T3 runs git in a project.** A counting `git` first on a dev server's PATH (#178's head, macOS, git 2.55.0,
  a scratch project of six files, the replay provider, a scratch home):
  - the diff panel open, idle: 14 calls in 66 s, 13 a minute;
  - the diff panel open, a replay turn every 10 s and a file edited every 2 s: 1,674 calls in 74 s, 1,357 a minute. In
    the 37 seconds that had any, a median of 55 and at most 96. Per changed file the diff panel runs `diff`,
    `check-attr`, `config` and a `refs/replace` lookup (about 141 each), and the checkpoints `add`, `update-index` and
    `hash-object`;
  - the server alone after its start, no browser: 54 calls in 66 s, nearly all for a large repository it had as a
    project.
- **How long a kata-clh VM takes to pause and resume**, and whether a write it had in flight lands after the pause
  returns: `sandbox-trial-pause.sh`, for Ultra, not yet run. Run locally with runc instead of Kata (no VM, so only its
  shape): `docker pause` p50 29 ms (max 63), resume p50 20 ms (max 67), and no write landed after the pause returned in
  50 cycles.

## Options

### (a) + (c): freeze the VM, then check and run git where no link is followed

Before host git runs in a routed project, the broker (root) freezes the project's VM: the sandbox's whole host cgroup,
Cloud Hypervisor's vCPUs with virtiofsd and the shim, so no request the VM had queued lands while git runs. It returns
once `cgroup.events` says `frozen 1`. The host makes 2b's checks, which now hold, and runs git in a mount namespace
where the project is mounted `nosymfollow` and `.git/objects/info` is hidden, so a link the walk didn't list (a loose
object) isn't followed either. Then the broker thaws the VM.

- **Closes:** the race, for every refusal 2b makes; links, by the walk while frozen and by `nosymfollow` besides.
- **Leaves:** host git still reads what the VM wrote (objects, refs, the index) as git's own trusted state.
- **Costs:** at 55 calls a second, a freeze per call can't keep up: at the runc shape's 50 ms a round it would need 2.75
  s a second. Freezing per T3 operation instead (a diff, a checkpoint, a push) keeps the VM frozen for as long as the
  host works on it, which while an agent edits with the diff panel open is nearly all the time: every edit the VM makes
  starts a recompute that stops the VM. A push holds it for the push's length. A server that dies mid-call leaves it
  frozen until the broker's deadline.
- **Work:** the broker's `freeze` and `thaw` (root: a deadline, counted for calls at once, its protocol and tests); a
  broker client in the server and in the workflows; T3's git grouped into operations it can freeze around (VcsProcess,
  the driver, checkpoints, the diff panel); the mount namespace, which needs root (a helper the broker runs) or
  unprivileged user namespaces, which Ubuntu restricts. Three or four PRs, one of them in upstream's files.

### (b): host git never opens the VM's .git; the VM is an untrusted remote

The host keeps a repository of its own for each routed project, which the VM can't write: its objects, refs, index and
T3's checkpoints. It takes the VM's commits only through git's protocol, served from inside the VM (`git upload-pack`
run there through the broker's `exec`, which `client.py` already speaks), with `transfer.fsckObjects` on, as from any
remote. It fetches when the VM's `HEAD` or a branch moves (read as data, as routing reads a `.git` file), not per call.
The diff panel, status and checkpoints run as now, with `GIT_DIR` the host's repository and the worktree's files read as
data. What writes the VM's repository runs in the VM: commits from the UI, a thread's `git worktree add`, the
workflows' merges and worktrees (with checks in the VM, sandbox step 4). Pushes go from the host's repository, of the
commit the workflow recorded.

- **Closes:** links, the race and alternates outright, for any number of calls: no host process opens the VM's `.git`.
  What the host takes of the VM's is what git's fetch protocol checks, which is written for untrusted peers.
- **Leaves:** the host's git still reads the worktree's files, as data, as it does now: it follows no link there, its
  attributes come from the empty tree, and it follows no `.gitignore` that's a link (git 2.32 on). A VM that rewrites
  its history makes the host fetch again, as any remote would.
- **Costs:** one VM `exec` per fetch, when the VM commits or moves a branch, not per call; the diff panel waits on one
  only when it shows a commit it hasn't fetched yet.
- **Work:** a remote helper on the host (`git-remote-invz`, over `client.py`); the host repositories and their life
  (made when a route is added, removed with it); T3's git in a routed project placed on the host's repository, and its
  writes sent to the VM through `client.py`; the workflows' git likewise; checkpoints in the host's repository. About
  five PRs, two of them in upstream's files (where VcsProcess and the driver place a call).

## Recommendation

(b). At the call rates measured, (a) either can't keep up or keeps the VM frozen for most of the time its agent works,
and it still has host git trust state the VM wrote. (b) costs a fetch per commit instead of a freeze per call, and makes
the boundary git's own: a remote that isn't trusted. Ultra's pause numbers can make (a) cheaper per round, but not
change how many rounds the diff panel needs.

## Consequences

To write once decided. Until then 2b's refusals stay as defence in depth, documented as racy in ADR 5, and no route is
turned on.
