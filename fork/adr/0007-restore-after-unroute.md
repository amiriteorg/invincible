# 7. A checkpoint restored after a route's removal is fetched into the project first

- **Status:** Accepted: #208 carried it, merged 11 Dec 2026 at 08:20 UTC. Changes ADR 6's restore after a route's
  removal.
- **Decided:** 11 Dec 2026, by the orchestrator, while #208 (ADR 6's PR 1b) was built.

## Context

ADR 6 gives a routed project a repository of the host's own, the archive, which no VM can write; T3's checkpoints of
the project's working tree are kept there. Once root's `unroute.py` takes the route away, the host's git takes the
project back, and a thread may restore one of those checkpoints. ADR 6 had that restore read the archive and write
nothing into the project's `.git`: its git would run with the archive's objects as alternates
(`GIT_ALTERNATE_OBJECT_DIRECTORIES`), and only the project's index and worktree would change, as in any restore.

Built in #208, that leaves a repository git can't commit in. Restored, staged, from the archive's objects as alternates
alone, the index names blobs the project's `.git` hasn't; the next `git commit`, run without them, fails ("invalid
object … Error building trees"), and `git add` doesn't repair it, the files' stat matching.

## Decision

A checkpoint the archive holds is fetched into the project's own `.git` first, as the same ref, then restored as T3
restores any checkpoint: index and worktree.

- Once the route is gone, and only then: `unroute.py` has stopped the VM and checked the project, so its `.git` is the
  host's again. `fetchFromArchive` (`apps/server/src/fork/hostRepository.ts`) refuses while the zone's route file
  routes the project, or can't be read to say it doesn't.
- By path, hardened as a fetch from a VM is: the file transport alone, no hook, and every object checked, whatever the
  project's `fetch.fsckObjects` and `transfer.fsckObjects` say. The project's own config otherwise applies, as to any
  fetch there: it's the host's, never the VM's (read-only in it, its includes refused by `unroute.py`), so a URL
  rewrite in it is the user's own.

## Alternatives

- **The archive's objects as alternates alone** (ADR 6 as accepted): nothing written into the project's `.git`, but no
  commit after a staged restore.
- **Restoring the worktree alone**, the index left as it was: git commits, but shows the whole restore as the user's
  own changes.

## Consequences

- A restore after a route's removal leaves a repository git can commit in, and `fsck --strict` finds it whole (#208's
  test).
- The project's `.git` gains the checkpoint's ref and objects, as a restore in any project has them.
- Nothing calls it yet: ADR 6's PR 2 places T3's checkpoints in the archive, and T3's restore of one, once its project
  is unrouted, fetches it in first.
- A checkpoint is the VM's working tree, so a restore brings the attributes the VM chose, as can the project's index,
  `HEAD` and any commit checked out, and git-lfs reads `.lfsconfig` from them too. `unroute.py` parses none of these:
  an attribute runs nothing unless the config git reads for the repository defines a driver (a filter's `clean`,
  `smudge` or `process`, a diff's `command` or `textconv`, a merge's `driver`), so it refuses while one is defined,
  naming the key, and zone setup warns of one. Against a driver defined later, it also refuses a `.gitattributes` in the
  project's folders giving `filter`, `diff`, `merge` or `working-tree-encoding` a value, and any `.lfsconfig`.

## Known limits

- An attribute that runs no program passes: a macro the host's own attributes define (`core.attributesFile`, the
  system's) setting `working-tree-encoding`, which a `.gitattributes` the VM wrote names, has the host's git re-encode
  those files once the project is unrouted. It needs no driver, so the config-side refusal doesn't see it, and
  `unroute.py` reads the names in a `.gitattributes`, not what the host's macros expand them to. No zone defines such
  a macro (11 Dec 2026).
