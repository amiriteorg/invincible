# Decision records

Why the fork is built as it is. Each record gives one decision's context, the decision, the alternatives and the
consequences. A record isn't rewritten to say something else: a later decision that changes it is a new record, and the
old one's status names it.

| #                                         | Decision                                                            | Status                    |
| ----------------------------------------- | ------------------------------------------------------------------- | ------------------------- |
| [1](0001-thin-fork.md)                    | A thin fork of upstream's main                                      | Accepted                  |
| [2](0002-microvm-kata-clh.md)             | A project's microVM: Kata Containers on Cloud Hypervisor            | Accepted                  |
| [3](0003-known-failing.md)                | The gate allows upstream's own failures on Ultra, listed one by one | Accepted, amended by #173 |
| [4](0004-keeperless-rooms.md)             | Bot rooms without a keeper                                          | Accepted                  |
| [5](0005-vm-route.md)                     | A zone's agents go to their project's microVM by root's route file  | Accepted                  |
| [6](0006-host-git-in-a-routed-project.md) | Host git in a routed project never opens the VM's .git              | Accepted, changed by 7    |
| [7](0007-restore-after-unroute.md)        | A checkpoint restored after unroute is fetched into the project     | Accepted                  |
| [8](0008-research-evidence.md)            | A research run's evidence: fixed inputs, files on disk              | Accepted                  |
| [9](0009-research-campaigns.md)           | A campaign of contests: one place, held in the workflow store       | Proposed                  |
| [10](0010-alchemi-beside-the-checks.md)   | Alchemi reviews a workflow's commits as a program beside its checks | Accepted                  |
| [12](0012-one-coordinator.md)             | A fleet has one coordinator, and its machines are told what to do   | Proposed                  |

Records 1 to 4 were written on 10 Dec 2026, after the decisions, from FORK.md, the code and its history, and the
agents' notes; the orchestrator confirmed the facts of 2 and 4. Their alternatives are the ones those sources show, or
that the decision rules out; none is claimed to have been weighed at the time unless it says so.

A new record takes the next number. It is Proposed until the pull request that carries the decision merges.
