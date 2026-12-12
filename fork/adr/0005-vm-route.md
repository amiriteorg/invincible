# 5. A zone's agents go to their project's microVM by root's route file

- **Status:** Accepted: #178 carried it, merged 10 Dec 2026 at 22:00 UTC. The gate below stays shut until the host's
  git is sound in a routed project.
- **Decided:** 10 Dec 2026, by the orchestrator, after an independent security review of #178.

## Context

ADR 2 gives a zone's project a microVM of its own. The server still starts every agent on the host, as the zone's user,
with the zone's whole home and the server's environment: its GitHub token, its `INVAPP_*` settings, every provider's key.
An agent routed to the VM is only walled off if nothing else agent-like runs on the host in the same project, and if the
choice of what runs where can't be changed from the host by what it is meant to wall off.

The server starts agents in several ways: ACP agents through the ACP runtime, Codex, Claude and the other providers
through their own adapters, some of them without the AgentScope at all (Claude's script entries), and terminals. A
project's folder isn't the only place its agents run: the server makes a thread's worktree under its own home
(`<home>/worktrees/<repository>/…`), outside the projects folder. And Invincible-Agent's executable can be overridden in
its settings, which changes the shape of its launch.

## Decision

- **Root's route file decides.** `/etc/invz-<zone>/vm-route.json`, root's and in folders only root can write, to /,
  named by its real path, read through one descriptor at each launch and session, and at each git call the workflows
  make. The zone's unit names it in `INVAPP_VM_ROUTE`. Named and missing, unreadable, or of the wrong shape, it refuses
  every agent launch and session, and the workflows' git; `"routes": []` is the way to none.
- **By repository, not by folder.** A launch or session belongs to a routed project if its folder, resolved, is the
  project or its worktrees folder, or any worktree of its repository. A folder is resolved as the kernel walks it, in
  the case its volume keeps, before it's matched: a link outside the routed folders (the zone's own) is followed, its
  text walked the same way; one in them, which the VM could have made, is refused, as is a folder named with a `..`,
  which the kernel takes from wherever a link before it leads. The repository is the project's own `.git`, a folder (a
  link, or a file naming another's, refuses the route). A worktree elsewhere is the project's if its `.git` file's
  gitdir, read as text with its `..` normalised, is under that `.git`: no link in or under any `.git` is followed, since
  the VM can write a routed project's, and no git runs. A gitdir in the project's folders but outside its `.git`, as
  written or resolved, is refused: the VM can have the host's git write one, from a `commondir` it planted or a
  `.git/worktrees` it linked elsewhere. A worktree the VM can't reach (a thread's, under the server's home) is refused,
  as is a folder whose `.git` is a link or names no gitdir.
- **Invincible-Agent alone is routed, by who it is.** Its launch names itself (`agent`, set where it is resolved), so an
  overridden executable is routed too. Any other ACP agent's launch in a routed project is refused, and no other
  provider's session opens there: the AgentScope is asked (`admit`) before every session opens, by the adapter registry
  whoever opens it, and before the session manager attaches a thread to one, which covers providers that never call the
  AgentScope.
- **Terminals are refused, or the route keeps them.** A person's terminal in a routed project is refused unless its route
  says `"terminals": "host"`; then it runs on the host and says so as it starts: "this terminal runs on the host, not in
  the project's microVM".
- **Nothing falls back to the host.** Every launch the route can't take fails at once, saying why, with exit 78.
- **Only the route's environment reaches the VM's process.** The client sends the route's `env` and the variables its
  `pass` names, nothing else of the server's. What the agent's ACP session carries is another way in (below).
- **No VM until the host is hardened.** The broker starts none for an ask that doesn't say `"hostHardened": true`
  (#180), and `client.py` says it only with `HOST_HARDENED` set, which waits for the host's git in a routed project to
  be sound: sandbox step 2b hardens it, but not against links the VM makes in `.git` or a VM racing its checks (below).

## Alternatives

- **A server setting** for the route: refused, as an agent on the host can edit `settings.json`.
- **Matching folders alone** (the project and `projects/.worktrees/<name>`): a thread's worktree under the server's home
  went to the host, with the server's environment.
- **Matching the launch's shape** (Invincible-Agent's CLI path and `acp`): an overridden executable went to the host.
- **Asking git** for a folder's repository: git reads the repository's config, which an agent in the VM can write.
- **Routing at the AgentScope's `wrap` alone**: some providers' launches never reach it.
- **Admitting sessions in the session manager alone**: the history importer opens sessions without it.

## Consequences

- With no route file named, or `"routes": []`, nothing changes.
- In a routed project, only Invincible-Agent runs, and only in the VM. The other providers, and terminals unless the route
  keeps them, are unavailable there until each is routed or allowed.
- Routing is per project: a zone's projects with no route still run their agents on the host, as before.
- A route applies to the sessions opened after it's added: one already open in its project, on the host, keeps running
  there until it ends, as the session manager reuses a live session without asking the scope again. Root ends the
  zone's sessions, by restarting its server, when it adds a route.
- Threads in worktrees under the server's home are refused until worktrees move under `projects/.worktrees/<name>`
  (sandbox step 3).
- A routed project still needs Invincible-Agent on the host, and npm, though its VM has its own: the server resolves the
  agent's executable before its launch is routed, which on first use installs the pinned package with the host's npm and
  sends ACP's `initialize` to it in its own folder, where nothing of the project or the VM reaches it. A known limit,
  until someone measures what it costs.
- **Covered, by this decision:** which launches and sessions go to the VM, and which are refused; the VM's process gets
  the route's environment only. A launch or session in a routed repository that the route can't place for certain is
  refused, not run on the host: a worktree whose gitdir, as written or resolved, is in the project's folders but outside
  its `.git` (the VM can steer the gitdir the host's git writes), and a folder named in the project's folders with a
  link in it. So nothing the route can't take runs on the host. **By #180:** `.git` itself, its config, hooks and info
  pinned read-only for the VM. **By sandbox step 2b:**
  - The host's git in a routed project, T3's own (VcsProcess's calls and the driver's: the diff panel, commits from the
    UI, a thread's `git worktree add`) and the workflows', is told its repository as checked, runs no hook from a hooks
    folder (T3's turns off those a config names too; the workflows' doesn't yet, ADR 6's PR 4) and none of the programs
    a config could name that the hardened list covers, keeps the host's
    own credential helpers and ssh command (never the repository's), with attributes from the empty tree; or is refused
    (a main repository's `commondir`, from which git takes refs whatever it's told, or a linked `.git/worktrees`, for
    every call, `git worktree add` among them; `alternates` in `objects/info`, through which git reads another
    repository's objects as the project's own; a link or a FIFO anywhere in `.git`, loose objects' files aside; a
    redirected worktree; a worktree's own config or a submodule's git unless the route allows them; git before 2.41),
    each checked before git starts (below). Its cost: the repository's `.gitattributes` don't apply to the
    host's git there: no LFS filter, line-ending conversion or textconv, so the diff panel and status show files as they
    are in the worktree and the repository, with none of those applied.
  - Text generation in a routed project is refused: it ran a provider's CLI on the host with the project's settings.
  - The checks gate is refused there until checks run in the VM (sandbox step 4).
  - A thread whose folders are some a routed project's and some not is refused, for its sessions and every turn.
  - The routed agent's sessions get only the MCP servers its route names (`"mcp"`, none when left out), listed or
    asked for over ACP: no other server's environment or headers, nor T3's bearer, unless named.
- **Not covered yet:**
  - Each refusal above, and 2b's refusal of a link or a FIFO anywhere in `.git` (loose objects' files aside), is checked
    before git starts, so a VM writing `.git` meanwhile can race it: with a loop planting and removing a main
    repository's `commondir`, 27 of 300 calls through the workflows' git read the other repository's `HEAD`. A link that
    wins has host git write where it leads (`FETCH_HEAD`, a reflog: shown) or read there (`objects`, `refs`, alternates:
    shown). So these refusals are defence in depth: ADR 6 has host git never open the VM's `.git`, the VM an untrusted
    git remote, and no route is turned on until that's built.
  - A route's `"gitAllow"` hands the VM config the host's git reads (a worktree's `config.worktree`, a submodule's
    config), which can name programs the hardened list doesn't cover (`gpg.ssh.program`, `core.gitProxy`, a remote's
    `uploadpack`): allowing it trusts the VM with them.
  - The VM's network: the egress step must not let a VM reach the server's MCP endpoint unless its route names T3's
    own, and then only with that session's bearer.
  - Checks in the VM (sandbox step 4), and worktrees under `projects/.worktrees/<name>` (sandbox step 3). The VM can write
    a workflow worktree's `HEAD` and `index` under `.git/worktrees/<run>/`, so when checks run in the VM, the commit
    they check is the workflow's own record of it, not that worktree's `HEAD`.
  - Read-only holds inside the VM only (inferred, #180's review): the shares behind `.git`'s `config`, `hooks` and
    `info` are writable on the host's side, so root in the guest's kernel could remount and write them. That takes an
    exploit of the guest kernel. The plan gives those parts read-only shares of their own (virtiofsd's read-only
    option), or checks their hashes on the host before each host git use.
