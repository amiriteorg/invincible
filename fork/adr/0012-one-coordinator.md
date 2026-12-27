# 12. A fleet has one coordinator, and its machines are told what to do

- **Status:** Proposed.
- **Decided:** 27 Dec 2026, for the fleet docket's first slice (F00 to F03), which runs nothing.

## Context

Work is to go to several machines: which one takes a job, whether it has room, and whether someone else is already
changing that branch. If two servers could each say yes, the last free place would be given twice, or two agents would
write to one branch.

What exists already decides alone. The engine starts one run for a key. A pool holds places, and a campaign's ledger is
written in the transaction that read it ([ADR 9](0009-research-campaigns.md)), which that record says holds for one
server. `placeBot` picks a linked machine by what each says of itself, and reserves nothing: two runs asking at once can
be given the same room.

## Decision

**One server admits.** It is the one whose workflow store holds the run. A linked machine is given a job and answers for
it. It never admits one of its own for the fleet, and a server that can't tell it is alone admits nothing.

**A plan is data, and its digest is what gets approved.** It is checked and turned into a schedule by code that starts
nothing. An approval names the digest, so a plan changed afterwards needs a new one. The digest covers the exact commits,
the policy, the machines allowed, the toolchain and the limits. It leaves out layout and what machines are doing now.

**Every machine's work is told in one form,** the receipt (`fork/fleet/receipt.mjs`,
`invincible-fleet/receipt@1`). What nobody saw is null, and a step whose end nobody saw is `unknown`, never `completed`.
It says whose clock its times are by, and times by two clocks are never subtracted. Its reason is a code, as a message can
hold a path, a name or what a command printed.

**The coordinator isn't named here.** Which machine it is, and which machine holds releases, is the owner's to say, and
this repository is public. Fixtures use the made-up names `build`, `protected`, `mini`, `desk` and `win`.

## Alternatives

- **Servers that agree among themselves.** It would survive losing the coordinator. It needs a consensus protocol and a
  third voter, for a handful of machines and one owner.
- **A lock file each machine writes to.** `appendOnce` (`fork/workflows/lib/record.mjs`) reads a file and then adds to it.
  Two processes can both read before either writes, so it stops a second line, not a second holder.
- **GitHub as the queue.** It is reachable from everywhere and already runs the gate. It knows nothing of memory, disk or
  a laptop that is asleep, and `.github/` is the owner's to change.

## Consequences

- With the coordinator down, nothing new starts. What is running goes on, and is accounted for when it is back.
- A plan can be looked at, compared and refused today, with no machine linked.

## Known limits

- Nothing reserves capacity yet. Until something does, a schedule is a preview and starts nothing.
- A server can't yet tell whether another one is admitting for the same machines.
