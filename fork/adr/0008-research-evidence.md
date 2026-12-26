# 8. A research run's evidence: fixed inputs, an evaluator out of reach, files on disk

- **Status:** Accepted: #374 carried it, merged 26 Dec 2026 at 01:13 UTC.
- **Decided:** 26 Dec 2026, for the research docket's first slice (IV-00, IV-01, RV-01).

## Context

A research run has two agents each change a project, measures both against the project unchanged, and says which is
better, or that neither is. A reviewer must be able to see why a candidate lost and measure it again. Three things can
make the answer worthless: inputs that move while the run is under way, a candidate that reads or alters what judges it,
and evidence that is changed or lost afterwards.

What the machine offers today was measured first ([RESEARCH.md](../workflows/RESEARCH.md), "What works today"). The
engine resumes a run after a crash and starts one run for a key. No place to run a candidate apart from its evaluator
exists: worktrees share a repository, this fork's checks run as the server's user, and Kata isn't on.

## Decision

**Inputs are fixed once, before any agent starts.** The project is its real path under a configured root. The commit is
a full id the project's own object database holds: no branch, no tag, nothing fetched. The evaluator and the policy are
names from lists in the release, never a command, a URL or a path, and the policy's values are kept with the run. The
request's digest is kept too, as the engine answers a key used twice with the first run, whatever the second asked.

**The evaluator stays out of a candidate's reach.** It holds the expected answers and the clock. A candidate returns
answers, and nothing it says about its own speed or correctness counts. A mode that runs an agent's code needs a worker
with a copy of the project of its own and no evaluator, held-out answer, other candidate, credential or network in it.
Until one is proven, only `fixture` is accepted: patches that ship with the fork, which nobody has to be kept from.

**Evidence is files, in one private folder a run,** owned by the server's user, outside every worktree. Each file is
written whole or not at all, never over another, and listed with its digest and size in a manifest that goes in last. A
folder with no manifest is a run that didn't finish.

- **Kept until its owner deletes it.** Nothing here deletes a run, a rerun included: it has an id of its own and names
  the first.
- **Held-out answers never enter a step's result or payload**, as the engine copies both into its trace, kept 30 days.
  A verdict carries reason codes and counts, not queries or expected ids.

**What is exported is the manifest with its private parts out:** threads, environments and the request's key. The format
is `invincible-research/run@1`: whole numbers for times (µs), bytes and money, and a reader refuses another major
version. A cost that isn't fully known says so, and is never shown as a total.

## Alternatives

- **A database table or a service.** Queries across runs would be easier. It adds a migration to upstream's schema and a
  second store to keep in step, for one machine and a handful of runs.
- **The engine's trace as the record.** It exists already, but goes after 30 days, stops at 32 MB, and would hold the
  answers.
- **Worktrees as the boundary between candidate and evaluator.** They keep edits apart, not reads: an agent can open
  any file the server's user can.
- **`sandbox-exec` on the Mac.** It is there and could hold a candidate, but Apple deprecates it, and nothing here has
  tested a profile for it. Whoever builds the live mode can weigh it.

## Consequences

- The contest can be built and proven now, with no model, container or remote machine. A live contest can't run yet.
- The records will be checked by plain JavaScript in `fork/workflows/lib/`, so a tool can verify a run's folder with no
  server.
- Runs take disk space until someone deletes them.

## Known limits

- Digests show a file that was damaged or changed by mistake. They don't stop someone who can write the folder: that
  person can write a new manifest too. Nothing is signed.
- A crash just before a file is put in its place can leave its temporary copy beside it. No manifest lists it.
