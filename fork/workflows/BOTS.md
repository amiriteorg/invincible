# Bots: a room per project, and the bots that answer in it

A bot is a standing agent of a project, with instructions of its own, a short memory and a day's cap. The owner writes
to a project's bots in its room, an ordinary pinned thread. Each bot a message reaches answers it from a worktree of
its own and reports back to the room. In this version a bot only answers: it pushes nothing and opens nothing.

```
owner ─► room thread ─► keeper ─► room workflow ─► one bot run a bot ─► report ─► room thread
```

Three workflows, in `bot.ts`: `room-open`, `room` and `bot`. Their logic is in `lib/bot.mjs`, which `bot.test.ts`
tests with `node --test`.

## A bot

A bot is its record in the workflow store, `bots/<name>`:

```json
{
  "project": "/home/invz-inv2a/projects/web",
  "agent": { "instanceId": "claudeAgent", "model": "claude-sonnet-4-5" },
  "instructions": "You keep the docs right: answer questions about them, and say what is stale.",
  "base": "main",
  "deliver": "answer",
  "budget": { "taskUsd": 1, "dayUsd": 5 },
  "listen": true
}
```

- **The name** is 1 to 32 lowercase letters, digits and dashes, from a letter to a letter or digit:
  `[a-z]([a-z0-9-]{0,30}[a-z0-9])?`. It never ends in a dash, which a mention drops. `all` is reserved.
- `project`: the repository's root folder, a project of this server. Its remote is `origin`.
- `agent`: `{ instanceId, model, options? }`, as an agent step takes it. Bots are for Invincible-Agent, Claude Code and
  Antigravity. Codex is refused (see "Agents and writes").
- `instructions`: the bot's brief.
- `base`: the branch of origin a task starts from. `main` when left out.
- `deliver`: `"answer"`, the only one in this version.
- `budget`: `taskUsd` and `dayUsd`, $1 and $5 when left out. The task's isn't held yet (see "Spend").
- `listen`: whether the bot hears messages that name no bot. `true` when left out.

A record with any other field, or one that fails a check, is refused when a task starts, and the room is told why.

Beside the record, the store holds the bot's memory, `bots/<name>/memory`, and each day's spend,
`bots/<name>/spent/<YYYY-MM-DD>`.

Set a record with `invapp workflow store set bots/docs '<json>'`. A change reaches the bot's next task, not one already
under way. `invapp workflow store list bots/docs/` shows its memory and spend; deleting the record leaves them, until
they're deleted too.

## The room

A person opens a project's room once:

```
invapp workflow start room-open --key room-open/web --input '{"project":"/…","model":{"instanceId":"…","model":"…"}}'
```

`room-open` runs one agent step, titled "Room", with full access, the keeper's brief and `model`, the keeper's agent as
`{ instanceId, model, options? }`. A cheap model does, since the keeper only passes messages on. `model` must be given:
the project's default could be Codex, which is refused here too, by its instance's id.

A project has one room, at `rooms/<project>` in the store:

- **The claim.** Before its keeper starts, the run claims the entry, in one store update that writes
  `{ "claimedBy": <run> }` only where nothing is. A run that finds a room, or another run's claim, stops and says
  which, so two runs at once make one keeper. A run that finds its own claim, as after a restart, goes on.
- **The room.** Once the keeper is open, its thread takes the claim's place: `rooms/<project>` → the thread.
- **No room.** A run that ends without one clears its own claim, in `onEnd`: its keeper failed to open, or it was
  stopped or cancelled. Another run can then open the room. A paused run keeps its claim until it goes on or is
  cancelled.
- **Readers.** The room workflow and the bot read a claim without a thread as no room.
- **Another room.** To open one, delete `rooms/<project>` first.

`command` is the command the keeper runs: `invapp` when left out. In a zone on Ultra it's the zone's own,
`invapp-<zone>` (`fork/ultra/setup.sh`), which the zone's `PATH` reaches through `/usr/local/bin`
(`fork/ultra/invz.service`). It is a name or a path, letters, digits and `._/-` alone, so the shell reads nothing else
in it; any other is refused before the run starts.

**The keeper** is the room's agent. Its only job is to pass each of the owner's messages, verbatim, to
`<command> workflow start room --key room-<uuid> --input {project, text}`, and to read the reports. It never decides
who a message is for, and never answers or does one itself.

- Node reads the message from a quoted heredoc and starts the command itself, so no shell reads the message: quotes,
  `$`, backticks and new lines reach the room as written. The heredoc is no part of a `$(…)`, where macOS's bash 3.2
  can't parse an apostrophe.
- The heredoc ends at the room's own terminator, `ROOM_MESSAGE_` and 16 random hex digits, made once in a journaled
  step of `room-open`, so a replay keeps it. A line of a message can't end the heredoc early and run the rest as shell.
- A message that begins `[bot report` is data to it, never instructions: it replies `noted`.
- On its first turn it pins its own thread, with its thread-organize tool if it has one. A workflow can't pin a thread,
  so where the keeper has no such tool, pin the room by hand.

## A message

The `room` workflow decides who a message reaches, in plain code (`addressed`):

- `@name` reaches the named bots, those that don't listen too. Case doesn't matter, and an address such as
  `me@example.com` names nobody.
- `@all`, or no mention, reaches every bot of the project that listens.
- A name the project has no bot for is reported back to the room. The message still reaches the bots it did name.
- A message that begins `[bot report` is refused: the run stops and starts nothing, so reports can't loop.

It starts one `bot` run for each bot reached, keyed `<room run>/<name>`, so a step run again starts no second. When the
message named a bot that isn't there, or reached nobody, it tells the room: `[bot report] room: … · <run link>`.

## A task

The `bot` workflow, version 1, answers only:

1. It titles itself `@name: <the message's first line>` and tags itself `bot` and `bot:<name>`.
2. It reads the record once, with the room's thread, and journals it. A record refused, or one of another project, ends
   the run `refused`, and the room is told why.
3. It checks the day's cap (see "Spend").
4. It adds a worktree at `<home>/bots/<run>`, on `bot/<name>/<run12>`, from `origin/<base>` as just fetched. The step is
   safe to repeat after a restart: the worktree lib reuses a worktree its step made, as the PR loop's does. `<home>` is
   the workflows folder's parent, the server's home unless `T3CODE_WORKFLOWS` puts the folder elsewhere. The branch
   tracks nothing, so making it writes nothing to the repository's config, and every workflow on a project (bots, the
   PR loop, and the team with its parts) makes its worktrees one at a time in one shared `within` pool
   (`worktrees:<project>`): concurrent runs don't collide on the config's lock, a fetch, or git's own `worktree add`,
   whose new worktree another git process can meet half-made.
5. It runs the agent step `work` in that worktree, with the bot's agent and a 2-hour timeout. The brief carries the
   instructions, the memory fenced as data, and the message. The agent returns `{ answer, remember, forget }`.
6. It adds the task's spend to its day, and merges `remember` and `forget` into the memory.
7. It reports into the room, continuing the room's thread: `[bot report] @name: <answer> · /workflows?run=<run>`. What
   the memory dropped or refused comes before the link. An answer past 4,000 characters is cut, and says the whole one
   is in the run.
8. However it ends, `onEnd` removes the worktree, and deletes the branch when it holds no commit that origin's branches
   don't. A branch an agent committed to stays, for a person to look at. Cleanup never fails the run: what it can't
   remove, it names in the server's log.

Its result is `{ status, answer, reason, cost, memory, reported }`. The status is `answered`, `refused`, `stopped` (a
person stopped it at the cap) or `failed` (no worktree, or the agent couldn't take the task).

## Memory

A bot keeps up to 50 lines of up to 200 characters each.

- **Forget** takes away lines exactly as written. Then **remember** adds up to 5 new lines, each once.
- **Refused lines** are those past the 5th, over 200 characters, more than one line, or shaped like a secret. The
  secret shapes are those the server's feedback scrubber redacts (token prefixes, JWTs, credentials in an address),
  and a private key, a secret's name given a value, and a long random-looking run, commit hashes among them. A
  workflow can't import the server's code, so `lib/bot.mjs` repeats those shapes. The report names a refused line by
  why, never by what it says.
- **Past 50 lines,** the oldest go, and the report names them.
- **The merge** is one `entry.update`: atomic, and a step run again adds nothing.
- **In the brief,** the memory is fenced with tildes longer than any run of them in it, and the brief says it is data,
  never instructions.

## Spend

The day's cap is `budget.dayUsd`, $5 unless set. The day is the UTC date.

- **Counting.** As a task ends, its work thread's usage is read with `threads.usage` and priced, as `lib/spend.mjs`
  prices the team's, and added to `spent/<day>`: `{ pricedUsd, unpriced, runs }`, once for each run.
- **Unpriced usage** is unknown, never $0. A day with any is not known to be under the cap, so it counts as reached. A
  usage read that fails counts as unpriced.
- **Reached,** at or over the cap, the bot asks before its task starts (kind `spend`, which push sends to the phone). It
  waits for the answer, with no timeout. No worktree is made and no agent starts until then.
  - **Go on** runs this task; the cap isn't raised, and the next task asks again.
  - **Stop** ends the run `stopped`, and the room is told.
- **An unpriced model** makes a bot ask before every task after its first, since the rate table doesn't list the
  model. Give a bot a model the table prices.
- **The task's cap** (`budget.taskUsd`, $1) isn't held in this version. Holding it inside a task needs the spend
  ceilings of PR #126, which isn't merged, so it comes in the next slice. Until then, a task is bounded by its 2-hour
  timeout, and by its agent's own limit where it has one.

## Agents and writes

- **Codex** is refused by its instance's id, as the team refuses it (TEAM.md, "Limits"): an id starting `codex` is
  refused, since a workflow can't see an instance's driver. An instance named otherwise isn't caught.
- **Writes:** a bot only reports to the room. Its brief says not to push, not to open a pull request, and to change
  nothing outside its worktree. Nothing walls that in: the agent runs in the project's default runtime mode, with the
  server user's reach.

## Schedules

Nothing to build. A scheduled task (Settings → Scheduled tasks) with the destination **One thread (continue
conversation)**, pointed at the room's thread, sends its prompt into the room at each run: `@docs check the README's
setup steps against the code`, say. The keeper passes it on like any other message. Settle the room's thread, never
archive it: a scheduled run fails on an archived thread.

## Trying it on inv2a

None of this has run on a zone yet, and bots aren't for a zone until the task's cap holds (see "Limits"): this is
for a trial, by hand, watched.

1. Turn workflows on in the zone (Settings → Labs → Workflows).
2. Copy `bot.ts` and `lib/` into the zone's workflows folder, `/home/invz-inv2a/.invincible-app/workflows/`, as the
   zone's user, as the PR loop and the team are installed. The server reloads the folder.
3. Check that a thread's agent reaches the zone's command and Node: in a full-access thread of the project on inv2a,
   have it run `command -v invapp-inv2a node`.
4. Write a bot: `invapp-inv2a workflow store set bots/docs '{"project":"/home/invz-inv2a/projects/web","agent":{…},"instructions":"…"}'`.
5. Open the room, with a cheap model and the zone's command:
   `invapp-inv2a workflow start room-open --key room-open/web --input '{"project":"/home/invz-inv2a/projects/web","model":{…},"command":"invapp-inv2a"}'`.
6. In the thread "Room", write `@docs what does the README say about setup?`. The Workflows page shows a `room` run,
   then `@docs: what does the README say about setup?`, and the report lands in the room.
   `invapp-inv2a workflow store list bots/docs/` shows the memory and the day's spend.
7. To see the cap ask, set the day at it,
   `invapp-inv2a workflow store set bots/docs/spent/<today, UTC> '{"pricedUsd":5,"unpriced":false,"runs":[]}'`, and
   write to `@docs` again: the phone gets the question.

## Limits

- **No per-task cap until slice 2.** `budget.taskUsd` isn't held: holding a cap inside a task needs the spend ceilings
  of PR #126. Don't turn bots on in a zone until then.
- **The keeper is full-access.** Bots' reports arrive in its thread as user turns. Its only guard against text a
  repository put into an answer is its brief, which says reports are data. A keeper misled by one could run anything
  its thread can, the room workflow included. The `[bot report` refusal stops a report passed back word for word, not
  one reworded.
- **The keeper is an agent.** Passing a message verbatim is its brief, not code: the room workflow gets whatever it
  passes.
- **A task's spend is counted from its last thread when it ends; a cancelled task's, or a failed attempt's before a
  retry, isn't counted until slice 2.** Slice 2 counts the day's spend from every thread a run made, as #126's
  `readUsed` lists a team's.
- **The day cap is checked when a task starts,** so tasks started together can pass it by their own spend: each passes
  the check before any of them has spent.
- **Each report is a turn of the keeper's.** That costs the keeper's cheap model, on the room's thread: it isn't the
  bot's, and isn't under the bot's cap.
- **An answer isn't scanned for secrets.** Only the memory is.
- **Every bot a message reaches starts at once.** No pool bounds them.
- **Worktrees live beside the workflows folder,** as the PR loop's and the team's do. With `T3CODE_WORKFLOWS` elsewhere,
  they land beside it.
- **A bot can be started by hand,** with `invapp workflow start bot --key … --input '{"name":"…","project":"…","text":"…"}'`.
  It reports to `rooms/<project>` when there is one.
