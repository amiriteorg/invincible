# 10. Alchemi reviews a workflow's commits as a program beside its checks

- **Status:** Accepted: #371 carried it, merged 27 Dec 2026 at 05:44 UTC.
- **Written:** 23 Dec 2026, from the owner's plan for Alchemi in this pipeline.

## Context

A workflow's gate runs one command, the repository's own checks. A review came later, on the pull request: through
GitHub, on the whole change, when the agents that wrote its parts were done. Three things were missing.

- **An owner.** A team's parts are merged before anyone reads them together. A failure there goes to whichever part the
  integrator names from the command's output, which is a judgment.
- **A hold on the repair.** The agent that is told of a defect also says when it is gone. A test deleted or skipped
  makes a command pass.
- **A memory.** Each run of a command starts from nothing, so a gate can't tell a finding it has seen from a new one.

`alchemi gate` answers all three on commits: it compares one with the base, names who brought each finding in from the
commits it is given, follows the findings of its last decision, and refuses a repair that loosened the check.

## Decision

**Alchemi runs beside the command, as a program, on the commit the command saw. Both have to pass.** It is off unless
the operator who starts a run sets `alchemi`.

- **The same program as CI's,** with no shell between, its answer held to a schema, to the commits it was asked about
  and to its own exit. What can't be read is `broken`, and never a pass. `lib/run-checks.mjs` starts it, the one file a
  microVM replaces, and refuses a routed project as it refuses its checks.
- **The engine matches no finding itself.** It hands over commits by owner, a team's plan and the decision before, and
  takes back tasks by owner. So one program decides what is new, whose it is and what closed it.
- **A finding goes to the thread of the part that owns it,** with no turn of the integrator's. A person is asked where
  the checks would ask one, and may let findings through.
- **What leaves the run has counts alone:** a question's title, a pull request, a line in `*.jsonl`. Only when Alchemi
  couldn't decide does a title give its reason, in one line. The findings stay in the run, and hold no value from the
  source.
- **A command's output is cleaned where the command ran,** before the engine sees it, of the credentials that Alchemi
  finds in the work. Output it can't clean isn't kept. In a microVM, then, such a value doesn't leave the machine.
- **What runs the project's code takes its VM as the sandbox.** Journeys, examples and test runs need more than a commit
  to read. The broker gives a VM a folder in memory and root's statement about the VM (`scratch` in `vm.conf`), and
  Alchemi in the image runs them there, with no Docker in the VM and no way out of it but the zone's. Off until root
  sets it, and no workflow asks for one yet.
- **A run without `alchemi` has the steps it had,** so the workflows keep their versions, and a run in progress resumes
  over the upgrade.

## Alternatives

- **In the command** (`vp run check && alchemi gate …`). It needs no code. But its answer is then a tail of text: no
  owner, no evidence, no memory between runs, and the integrator guesses where it goes.
- **`alchemi review`, its findings matched here.** That is a second place that decides what a finding is, apart from
  CI's.
- **Alchemi's MCP server, given to each agent.** An agent can ask it while it works, and may still. A gate has to hold
  when the agent doesn't ask.
- **Docker, or a VM of its own, in the project's VM** for what runs the code. The VM has no root and no capability, and
  either would need them.
- **The review on the pull request alone,** as it was. It needs GitHub, and it comes when the parts' threads have ended.

## Consequences

- A part can't pass with a new finding, and the merged branch says whose each one is. A repair has a pair to show for
  it: the commit its check failed on and the one it passes on.
- A team's parts are held to their plan: to each other's contracts, to the placeholders the scaffold left them and to
  tests that run what they provide. A plan Alchemi can't read goes back to the planner, as any other does.
- Each check of a commit costs one more step, for as long as Alchemi needs to read the repository. It takes the same
  places in the zone's pool as the checks.
- An operator installs `alchemi` on the zone and picks the rules that only report. A new module without a test fails
  otherwise (`testing.no-import`).
- `fork/alchemi-standin.mjs` stands in for it in this repository's tests, so they need no binary. `ALCHEMI_BIN` runs the
  same tests on a real one.

## Known limits

- An agent runs as the server's user, so nothing here keeps it from a binary or a record outside its worktree.
- The rules are static. A pass says nothing of how the code behaves.
- A routed project has no gate at all until checks run in its VM (ADR 5), and so no Alchemi.
- In its VM, an agent and Alchemi's checks are the same user. So an agent could read what a check expects, or change its
  files while it runs. A check that has to hold against the agent needs another VM, from the same image.
- What the broker states was tried with Docker's own runtime, not with Kata.
