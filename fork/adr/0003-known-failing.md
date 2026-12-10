# 3. The gate allows upstream's own failures on Ultra, listed one by one

- **Status:** Accepted; amended 10 Dec 2026 by #173: tests are matched by suite, file and name, with the server's
  shards (`server<n>`) as one suite, as the shard a file runs in moves when test files are added. A line naming no
  file, a shard's exit or its unhandled errors, stays its shard's.
- **Decided:** 3 Dec 2026, tightened on 6 Dec (#35, #53) and 10 Dec (#147). Recorded 10 Dec 2026 from FORK.md,
  `fork/ultra/` and their history.

## Context

Every commit is gated on Ultra before it ships (FORK.md, "Building, testing, releasing"): upstream's whole suite and
typecheck, as upstream's CI runs them, and the fork's own tests. Ultra isn't upstream's CI. The tests run as its build
user, the suites that need loopback ports in a network namespace of their own (`bwrap`), and the web's browser tests in
its headless Chromium, with its fonts.

Some of upstream's own tests fail there on upstream's own commit. On 3 Dec, a web layout test measured a row at 29 px,
not over 40. On 9 Dec, two PeerLinks tests needed a name resolver, which the sandbox has none of. A gate that wants every
test green would never pass.

A loose list hides new failures. On 6 Dec, #35 found that the gate passed a suite wherever one of its failures was
known, so a known failure masked an unhandled error. #53 found that a test listed once passed however often it failed.
On 9 Dec, #143 merged an upstream sync without a baseline run, and the gate then stopped its deploy on the two PeerLinks
tests (#144 listed them).

## Decision

`fork/ultra/known-failing.txt` lists upstream's own failures on Ultra, and nothing else:

- A test is listed only once it fails the same way on upstream's own commit in two runs on Ultra:
  `fork/sync-ultra.sh --baseline`, then its failing files again in the baseline's folder.
- Each line names the suite, file and test, and says why. A line allows one failure: a test that may fail twice is
  listed twice.
- The gate (`fork/ultra/gate.sh`, `fork/ultra/verdict.mjs`) fails on any failure that isn't listed, on any beyond the
  times a line is listed, and on an unhandled error beside them. A listed test that passes is reported, and its line may
  go.
- A flaky test is fixed or run again, never listed. A failure of the fork's own tests is never listed.
- A sync with a new upstream commit runs that commit's baseline before it lands.

## Alternatives

- **Skip or quarantine the failing tests.** The fork skips none of upstream's tests (FORK.md, 8.), and the owner's
  standard forbids quarantining a test silently.
- **Edit upstream's tests to pass on Ultra.** Each edit is a row in FORK.md's table and a place a merge can conflict
  ([1](0001-thin-fork.md)).
- **Pass a suite when any of its failures is known**, as the gate first did. A new failure hides behind an old one
  (#35, #53).
- **Gate somewhere other than Ultra**, such as upstream's CI or a hosted runner. Ultra is where the fork ships, and the
  gate runs on the Node the zone's server runs.

## Consequences

- A gate can pass with listed tests failing. Its verdict says which failed as listed (`known.txt`), and which listed
  tests passed.
- The list matches a test by suite, file and name, not by the reason it fails. A listed test that starts failing for a
  new reason passes the gate unseen until its line goes.
- Each sync with a new upstream commit costs a baseline run on Ultra, and a person reads a new failure before it is
  listed.
- A line stays until someone removes it. The verdict names the listed tests that passed, so a stale line can be found.
