# 4. Bot rooms without a keeper

- **Status:** Proposed (#145)
- **Decided:** 9 Dec 2026, around 21:00 UTC, by the orchestrator. Recorded 10 Dec 2026; the orchestrator confirmed the
  facts.

## Context

A project's bots take the owner's messages in its room, a pinned thread (`fork/workflows/BOTS.md`). In a room opened by
`room-open`, a keeper agent passes each message, verbatim, to the `room` workflow, which routes `@name`, `@all` and
`stop` in plain code; the keeper decides nothing. A bot's report comes back through the keeper too. So each message
costs the keeper a model turn, and each report another: 1 + 1 turns (#145's count, from
`apps/server/src/workflows/bot.fork.test.ts`).

On 8 Dec 2026 the owner chose the keeper for the first version.

## Decision (proposed)

A room opened from the apps has no keeper, to save a model turn per message. Keeper rooms stay as they are.

- `bots.openRoom` makes the pinned room thread with no agent turn, and records it as `{ threadId, keeper: false }`.
- `bots.send` starts the `room` workflow and posts the owner's message into the thread without a turn. `room` and `bot`
  post their reports the same way (`threads.post`). A message and its reports spend 0 + 0 room turns.
- Every command that would start a turn on such a thread is refused (`KeeperlessRoomGuard`), so nothing wakes an agent
  there that has no brief.

## Alternatives

- **A keeper in every room**, the owner's choice for the first version: a model turn per message and per report, to pass
  on text that code routes anyway.
- **A keeper on a cheap model**, as BOTS.md suggests for `room-open`: cheaper, but still a turn per message and per
  report.

## Consequences

- A message sent from the apps, and each report, costs no model turn.
- The server gains the `bots.*` RPCs and their contracts, and a guard at the orchestrator's dispatch. The apps gain a
  Bots panel: the web and the desktop app in #145, the phone after it.
- Two kinds of room share `rooms/<project>` in the workflow store, so code that reads a room handles both.
- Agents' store tools refuse the `rooms/` and `bots/` keys, so an agent can't mark a thread keeper-less or change a bot.
- Until #145 merges, none of this is on main. If #145 closes unmerged, this record's status becomes Rejected.
