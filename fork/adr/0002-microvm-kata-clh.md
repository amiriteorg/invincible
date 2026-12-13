# 2. A project's microVM: Kata Containers on Cloud Hypervisor, not Firecracker

- **Status:** Accepted. Built and installed on Ultra, not in use yet.
- **Decided:** 6 Dec 2026. Recorded 10 Dec 2026; the orchestrator confirmed the facts.

## Context

A zone is apart from every other: its own Linux user, folder, unit, port and egress rule (FORK.md, "Building, testing,
releasing"). Inside it, every agent runs as the zone's user, with read and write on the zone's whole home: its database
and secrets as well as every project. Nothing walls one project, or the agent working in it, from the rest of its zone.

On 6 Dec 2026, around 15:50 UTC, the owner asked about Firecracker microVMs and left the choice to the orchestrator:
"the most optimal way for security without adding too much unnecessary complications".

A trial on Ultra the same day compared plain containers with Kata Containers on QEMU (Kata's default) and on Cloud
Hypervisor (CLH). It ran through `ctr`, with no change to Docker's daemon (measured 6 Dec 2026, 16:47 UTC, not
committed):

|                                | runc  | Kata + QEMU | Kata + CLH |
| ------------------------------ | ----- | ----------- | ---------- |
| Start to first output (median) | 66 ms | 1555 ms     | 721 ms     |
| Memory, idle                   | 5 MiB | ~249 MiB    | ~195 MiB   |

File-heavy work in the folder shared with the host ran 6 to 17 times slower than on the host: a pnpm install took 28 s,
against 3.8 s. The escape probes held. No network was configured in the trial.

## Decision

One microVM per project, on Kata Containers with Cloud Hypervisor (Docker's `kata-clh` runtime):

- **In the VM:** the agent, its commands and terminals, and that project's folder alone. **Outside it:** the zone's
  database, its keys and its other projects.
- **The broker.** One per zone, as root, with no shell; the zone never gets Docker's socket. It starts a project's VM
  and runs commands there (`fork/ultra/vm/`; FORK.md, "A project's microVM").
- **A command's environment** goes to the supervisor in the VM as its first stdin frame, never through `docker -e`,
  which would let the zone write a root process's environment (`LD_PRELOAD` and the like).
- **Off by default**, behind a setting: one agent provider and one project first, then wider. This step was approved
  the same day.
- **The performance target:** file-heavy work within about twice the host's time.

## Alternatives

- **Firecracker.** It has no virtio-fs, so a project's files would be copied in and out of the VM. Kata's Firecracker
  runtime also needs containerd's devmapper snapshotter, which would change storage for every container on the host.
- **Kata on QEMU.** CLH is of the rust-vmm class Firecracker is, with virtio-fs and hotplug. In the trial, QEMU also took
  twice CLH's time to start and idled at more memory.
- **Containers alone (runc).** The fastest and lightest in the trial, but a container shares the host's kernel.
- **No change.** Every agent keeps the zone's whole home within reach.

## Consequences

- Docker on Ultra has a `kata-clh` runtime, registered on 6 Dec 2026, with seccomp on in the guest
  (`disable_guest_seccomp = false`).
- virtiofsd runs with `--modcaps=-mknod:-setfcap:-fsetid`, after a review showed a guest could create device nodes in
  the shared project folder.
- Kata passes no stdin EOF on, and a killed client leaves its process running in the VM. So the supervisor in the VM
  (`sv.py`) gives a command the EOF it gets and, as its subreaper, kills every process under it when the client goes.
- Each VM costs memory (~195 MiB idle in the trial), and the broker caps how many run at once (`vms`).
- File-heavy work is the cost: 6 to 17 times the host's time in the trial, against a target of about twice.
- Not shown yet: file-heavy work near that target, and a VM's network, which the trial didn't configure.
- The broker (#64, merged 7 Dec 2026) is installed on Ultra. Its socket isn't enabled, and no agent is routed there.
