# Research: a contest between two changes

Two candidates change a project, each is measured against the project unchanged, and the result says which is better, or
that neither is. This is being built in steps, and there is no workflow to start yet. The decisions behind it are in
[ADR 8](../adr/0008-research-evidence.md).

## What works today

Measured on 26 Dec 2026 at `584f38404`, on a MacBook (macOS, arm64) with Node 26.14.0, against a server of its own with a
scratch home. Only what a row says was run was run.

| Capability                              | State               | What was seen                                                                                                                                                               |
| --------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workflows on                            | Works               | `"workflowsEnabled": true` in the home's `userdata/settings.json`, or Settings                                                                                              |
| A definition in `lib/`                  | Works               | Registered once with the one that imports it; every import resolved from the workflows folder, with no source checkout there                                                |
| One run for a key                       | Works               | The same key gave the same run id, a new key a new one. **The same key with other input also gave the first run, without a word**                                           |
| A crash                                 | Works               | The server was killed while a child run waited. Both runs finished after its restart, and each step had run once                                                            |
| Refusing an unknown field               | Possible, with care | A plain `Schema.Struct` drops the field in silence. In a scratch definition, a struct that keeps the rest, with a check on it, refused the run and still got its Start form |
| A schedule                              | Works, by its code  | `daily` uses the machine's timezone (Europe/Copenhagen here) and has no setting for another. It skips a time missed by more than 10 minutes. Not run                        |
| Worktrees on this machine               | Works               | The existing tests, with real git (`worktree.test.ts`, `crew.test.ts`). Edits are apart, the repository is shared                                                           |
| A worker that can't reach the evaluator | **Missing**         | Docker has no daemon here. Kata on Ultra is off (`HOST_HARDENED` is false). `runChecks` runs as the server's user                                                           |
| A clean worker for a rerun              | **Missing**         | As above. A rerun on this machine is a new process and a new copy, not a new machine                                                                                        |
| Spend held before a turn                | Partly, by its code | A run's spend is read before each turn. Only Claude, and invincible-agent through ACP, can hold a ceiling during one ([TEAM.md](TEAM.md)). No paid turn was run             |
| Spend known afterwards                  | Partly, by its code | A thread that can't be read, or a model with no price, counts as unpriced, never as free                                                                                    |

So a request's `mode` will take only `fixture`: patches that ship with the fork, run by the fork's own tool. A mode that runs an agent's
code stays off until a worker that can't reach the evaluator is proven. Nothing else depends on it.

## A request

`lib/research.ts` holds the schema a Start form is made from, `lib/evidence.mjs` the check itself:

```json
{
  "project": "/absolute/path/to/fixture",
  "baseCommit": "0123456789abcdef0123456789abcdef01234567",
  "task": "Reduce query latency while preserving every ordered result.",
  "adapter": "fixture-v1",
  "mode": "fixture",
  "policy": "pilot-v1",
  "seed": 41,
  "candidateCount": 2
}
```

The project must be a repository's own folder under a configured root, and `baseCommit` a full commit id it already
holds. A branch, a tag's id, a commit that would have to be fetched, an unknown field and an evaluator that isn't
installed are each refused, with the reason.

Use a new key for a new request: see "One run for a key" above.
