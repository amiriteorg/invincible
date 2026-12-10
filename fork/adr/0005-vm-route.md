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
  project or its worktrees folder, or any worktree of its repository: the gitdir and common directory git would find,
  read from files, with no git run. A worktree the VM can't reach (a thread's, under the server's home) is refused.
- **Invincible-Agent alone is routed, by who it is.** Its launch names itself (`agent`, set where it is resolved), so an
  overridden executable is routed too. Any other ACP agent's launch in a routed project is refused, and no other
  provider's session opens there: the AgentScope is asked (`admit`) before every session opens, by the adapter registry
  whoever opens it, and before the session manager attaches a thread to one, which covers providers that never call the
  AgentScope.
- **Terminals are refused, or the route keeps them.** A person's terminal in a routed project is refused unless its route
  says `"terminals": "host"`; then it runs on the host and says so as it starts: "this terminal runs on the host, not in
  the project's microVM".
- **Nothing falls back to the host.** Every launch the route can't take fails at once, saying why, with exit 78.
- **Only the route's environment reaches the VM.** The client sends the route's `env` and the variables its `pass` names,
  nothing else of the server's.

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
- Threads in worktrees under the server's home are refused until worktrees move under `projects/.worktrees/<name>`
  (sandbox step 3).
- **Known paths this doesn't close:**
  - The T3 MCP server's bearer token reaches the agent through the ACP session's start, not its environment, so the route's
    allowlist can't filter it. With the VM's network `none`, it reaches nothing. The egress step must not let a VM reach
    the server's MCP endpoint unless that token is scoped to the session.
  - Text generation (Claude's investigate mode, Codex's `exec`, read-only) runs on the host in the project's folder, and
    never through the AgentScope.
  - The checks gate runs the repository's commands on the host until checks move into the VM (sandbox step 4).
  - T3's own git (the diff panel, commits from the UI) and the workflows' run on the host. In a routed project they're
    told the repository as checked, run nothing a config file or a worktree's attributes name, and refuse what the VM
    could have redirected or made config of (sandbox step 2b, `fork/hostGit.ts`, `lib/host-git.mjs`). Left: git still
    takes refs from a worktree's `commondir` (checked just before, so only a write in between reaches them, and the VM
    can write the refs themselves anyway); a forge CLI's own git finds the repository itself, hardened; and the session
    scanner's `git symbolic-ref` for reftable repositories reads config and runs nothing.
