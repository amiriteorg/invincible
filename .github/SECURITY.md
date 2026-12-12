# Security policy

This repository is Invincible Wrangler, an unofficial fork of T3 Code. Report a vulnerability in it privately, never in
an issue, a pull request or a discussion.

## Reporting

- **Report it on GitHub, privately:** on the repository's Security tab, "Report a vulnerability"
  (<https://github.com/amiriteorg/invincible/security/advisories/new>). Only the owner sees it.
- If there's no such button, private reporting isn't on yet. Open an issue that says only that you have a security
  report, with no details, and the owner will reply with a private way to send it.
- Say what you found and where (a commit, a release or a file), how to reproduce it, and what it lets someone do.
- A report opens a private advisory, where the owner works on it with you. A fix lands on `main`, and the advisory is
  published once a release carries it, with credit to you if you want it. There is no bounty.
- A problem in T3 Code's own code, where this fork doesn't change it, is T3 Code's to fix: report it as
  [T3 Code's security policy](https://github.com/pingdotgg/t3code/security/policy) says. If you can't tell which it is,
  report it here.

## Scope

In scope:

- the fork's own code (`fork/`) and the upstream files it changes (the table in [FORK.md](../FORK.md));
- what it builds: the Invincible Wrangler desktop app, the phone app, and a server built from this repository;
- its CI and release workflows (`.github/workflows/`) and the hooks of its self-hosted runners;
- how it runs its servers on Ultra (`fork/ultra/`): a zone's unit, its network rules, backups and the microVM broker.

Out of scope:

- T3 Code's own code where the fork doesn't change it: report that to T3 Code;
- services the fork uses but doesn't run: GitHub, Apple, Cloudflare, npm and the agents' model providers;
- what a full-access session can do by design: it equals a shell as the server's user (the root
  [SECURITY.md](../SECURITY.md), "The model in one paragraph");
- denial of service by volume, social engineering and physical access.

Test on a build or server of your own. Don't test against the owner's servers or services, and don't read data that
isn't yours.

## What is and isn't sandboxed

- **A server is not a sandbox.** The desktop app, or a server run from this repository, runs its agents and terminals
  as the OS user it runs as, with that user's files and network. The modes an agent offers, such as asking before it
  acts, are that agent's own: T3 Code adds no sandbox of its own.
- **A zone on Ultra** is one of the fork's servers, apart from every other (FORK.md, "Building, testing, releasing"):
  - It has its own Linux user, folder, port and systemd unit. The unit holds no capabilities and keeps the kernel,
    devices and most syscalls out of reach. The user has no cron or at job and no SSH login.
  - It reaches the internet and DNS, its own port, and loopback listeners of its own unit. It can't reach private,
    Tailscale, link-local or container networks, another zone, or the host's other services.
- **Inside a zone, nothing walls projects apart.** Every agent runs as the zone's user and can read and write the
  zone's whole home: its database, its secrets and every project. It can also reach the internet, so it can send what
  it reads anywhere.
- **A project's own microVM** (Kata Containers on Cloud Hypervisor, `fork/ultra/vm/`) is built and installed, but not
  turned on: no agent runs in one yet (FORK.md, "A project's microVM").
- **CI.** Pull requests run on GitHub-hosted runners, with read-only tokens and no repository secrets. Each
  self-hosted runner refuses every job but its own: Ultra's gates and deploys `main`'s commits, and the Mac mini's
  signs `v*` tags of `main`.
- **Signing.** The keys stay in keychains on the owner's Macs, locked except while signing. While the phone app is
  signed on the Mac mini, its App Store Connect key sits in a private folder there, where the mini user's other
  processes could read it (FORK.md, "The phone apps").
- **Push.** A zone's push sender is the one program that reads the owner's Apple key. The server has no key.
