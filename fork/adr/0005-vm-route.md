# 5. A zone's agents go to their project's microVM by root's route file

- **Status:** Proposed (#178).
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

- **Root's route file decides.** `/etc/invz-<zone>/vm-route.json`, root's and in folders only root can write, to /, read
  through one descriptor at each launch and session. The zone's unit names it in `INVAPP_VM_ROUTE`. Named and missing,
  unreadable, or of the wrong shape, it refuses every agent launch and session; `"routes": []` is the way to none.
- **By repository, not by folder.** A launch or session belongs to a routed project if its folder, resolved, is the
  project or its worktrees folder, or any worktree of its repository. A folder is resolved before it's matched, so a
  link above the routed folders (the zone's own) is followed; a folder named in them with a link in it, which the VM
  could have made, is refused. The repository is the project's own `.git`, a folder (a link, or a file naming another's,
  refuses the route). A worktree elsewhere is the project's if its `.git` file's gitdir, read as text with its `..`
  normalised, is under that `.git`: no link in or under any `.git` is followed, since the VM can write a routed
  project's, and no git runs. A gitdir in the project's folders but outside its `.git`, as written or resolved, is
  refused: the VM can have the host's git write one, from a `commondir` it planted or a `.git/worktrees` it linked
  elsewhere. A worktree the VM can't reach (a thread's, under the server's home) is refused, as is a folder whose `.git`
  is a link or names no gitdir.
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
- **No VM until the host is hardened.** `client.py` ships `HOST_HARDENED = False` and starts no VM; the broker starts
  none for an ask that doesn't say `"hostHardened": true` (#180). Sandbox step 2b sets it, once what's below under
  "not covered today" is closed.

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
- **Covered today, by this decision alone:** which launches and sessions go to the VM, and which are refused; the VM's
  process gets the route's environment only. A launch or session in a routed repository that the route can't place for
  certain is refused, not run on the host: a worktree whose gitdir, as written or resolved, is in the project's folders
  but outside its `.git` (the VM can steer the gitdir the host's git writes), and a folder named in the project's
  folders with a link in it. So nothing the route can't take runs on the host, as far as routing reads it: the host's
  own git in the project is the next point's.
- **Not covered today**, each closed before the gate opens (#180, sandbox step 2b), none of it reachable while no VM
  can start:
  - The project's whole folder, `.git` included, is mounted read-write in the VM. #180 pins `.git` itself and its
    config, hooks and info read-only.
  - The host's git in a routed project, T3's own (the diff panel, commits from the UI, `git worktree add` for a thread)
    and the workflows', reads what the VM wrote: hooks, fsmonitor, a `commondir` (the repository's own or a
    worktree's), `config.worktree`, submodules' git. Routing refuses a worktree whose gitdir that left outside `.git`,
    but the host's git has run by then. Sandbox step 2b's host git refuses a main repository's `commondir`, and a
    `.git/worktrees` that isn't a folder of its own, for every call, `git worktree add` among them; it hardens the rest
    or refuses.
  - Text generation (Claude's investigate mode, Codex's `exec`) runs on the host in the project's folder, with the
    project's own settings and their hooks, never through the AgentScope. 2b refuses it or runs it without them.
  - The checks gate runs the repository's commands on the host until checks move into the VM (sandbox step 4); 2b
    refuses it in a routed project until then.
  - A thread's other folders are writable roots beside its working folder, which alone is checked. 2b refuses a thread
    any of whose folders is in a routed repository unless all of it is routed.
  - MCP servers' environment and headers, and the T3 MCP server's bearer token, reach the agent through the ACP
    session, around the route's environment. 2b filters MCP servers to the route's list (none by default). The egress
    step must not let a VM reach the server's MCP endpoint unless that token is scoped to the session.
