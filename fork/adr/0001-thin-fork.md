# 1. A thin fork of upstream's main

- **Status:** Accepted
- **Decided:** 3 Dec 2026. Recorded 10 Dec 2026 from FORK.md, git and the agents' notes.

## Context

The first fork, branch `invincible`, was built on upstream's v0.1.13 (`bc0f04da94f6`, 26 Nov 2026). It edited 653 of
upstream's files, added 588 and removed 10 (`git diff --name-status bc0f04da94f6 9221ca0925`, the branch's head).

Upstream moves fast: 2,108 commits landed between that base and the upstream commit inv2 began from (`450925de8a67`,
3 Dec 2026), 1,977 of them titled as fixes. Merging that one commit into the old fork conflicts in 111 files
(`git merge-tree --write-tree 9221ca0925 450925de8a67`, run 10 Dec 2026). Every sync was a large merge by hand, which
the agents' notes of 3 Dec blame for the old fork's bugs. Nothing ran on the old fork yet, and on 3 Dec the owner allowed
it to be torn down.

## Decision

Start again from upstream's main, as a thin layer over it (FORK.md):

- The fork's own code lives in `fork/`. An upstream file is edited only where a default decides what the app touches
  (its home, ports, cookies and ids), or where something of T3's is turned off: a line or two at the call site.
- T3's names become the fork's in what is built (`fork/rebrand.ts`), not in the source. Upstream's tests run as they
  are: one that names a default the fork changes gets the fork's name as it loads (`fork/test-names.ts`), and none is
  skipped.
- Each upstream file the fork edits is a row of FORK.md's table. `fork/upstream-merge.sh` holds the table to the edits,
  and takes upstream's main every day (`.github/workflows/upstream-sync.yml`).
- Isolation is a server per trust zone, with its own Linux user, home, port and egress rules on Ultra, rather than walls
  inside one server, so it takes no edit of upstream's.
- What the old fork had beyond that comes back one piece at a time, only where it earns its place (FORK.md, "Left out of
  inv2, for now").

## Alternatives

- **Keep the old fork and merge upstream into it.** Every merge meets its edits: 111 files in conflict for the commit
  above.
- **Stay on an old upstream.** No merges, but none of upstream's fixes either.
- **Send the changes upstream.** They are mostly the fork's own identity and T3's services turned off, which upstream
  has no use for.
- **Walls between projects inside one server**, as the old fork had. They edit upstream's server, which is the cost this
  decision avoids.

## Consequences

- A merge of upstream seldom meets an edit of the fork's. When it does, `fork/upstream-merge.sh` names the file and what
  FORK.md says the fork changed there.
- The table is the cost to watch. It began at 33 files (FORK.md's first version, `4e6638052c`), and its count line says
  what it holds now: the phone's agent and key screens, Bitwarden Secrets Manager, the server's own push and workflow
  features have since been added as upstream files outside `fork/`. Each row is a place a merge can conflict.
- Run from source, the app says T3's words; only a build says the fork's, and `fork/check-dist.mjs` fails a build that
  still names T3.
- Some of upstream's tests fail on Ultra on upstream's own commit; the gate allows them only as listed, one by one
  ([3](0003-known-failing.md)).
- What the old fork had and inv2 doesn't (its walls, its keys program, approvals, the phone's rewrites) is missing until
  each comes back.
