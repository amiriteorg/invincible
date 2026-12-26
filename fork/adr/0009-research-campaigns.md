# 9. A campaign of contests: one place on the machine, held in the workflow store

- **Status:** Proposed.
- **Decided:** 26 Dec 2026, for the research docket's DS-01.

## Context

A campaign runs several contests unattended. It must not run two at once, start one twice after a crash, spend past a
limit, or go on for longer because the server restarted. The engine already starts one run for a key and resumes it. It
doesn't know that two workflows share a machine, or what a child may cost.

## Decision

**One place, taken twice over.** Every contest, a person's too, holds the engine's pool `research`, with one place. A
campaign's task also has an entry in a ledger in the workflow store, written in the transaction that read it. The pool
gives the order. The ledger covers what the pool can't: a paused campaign gives its place in the pool back while its
contest may still be going.

**Times are absolute and saved first.** A campaign's end, a task's and a candidate's turn are each on disk before what
they limit starts.

**The most a task may cost is held before it starts,** in whole minor units, at a rate kept with it. A cost nobody can tell
stays at what was held and stops further paid work. No mode is paid today.

**Nothing begins beside something that is still stopping.** A cancelled run gives its place in the pool back at once, while
what it started takes seconds more. So a contest first waits until nothing of research runs on the server any more. A
campaign that finds the ledger's place held by one that has ended waits for that one's contest, and gives it back. Each
process holds a pipe from the server and stops when it closes, so a killed server leaves none behind.

**A fresh run cut short is a person's.** It is a process the engine doesn't know. After a crash it is waited for, for
seconds, and what it came to is read. A second one is never started by itself.

## Alternatives

- **The pool alone.** Simpler, but a paused campaign would let a second contest start beside its own.
- **Files for the ledger, as for evidence.** They would need a lock of their own. The store has transactions.
- **Starting an interrupted fresh run again.** One that never says how it ended may still be going, and a process id
  doesn't tell, as another process can have it by then.

## Consequences

- A contest started by hand waits while a campaign's is going, and the other way round.
- A paused campaign holds up the others until someone resumes or cancels it.

## Known limits

- A contest started by hand looks at the pool and at what runs now, not at the ledger. If a campaign were paused while its
  contest went on, one started by hand could begin between two of that contest's steps.
- It holds for one server. Two servers on one machine, or two machines, don't share a store.
- A cost that isn't known has no way to be settled by hand yet. A paid mode needs one first.
