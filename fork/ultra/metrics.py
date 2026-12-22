#!/usr/bin/env python3
# The unattended loop's numbers, from a snapshot of a zone's database: one fork/ultra/switch.sh takes before a release
# (/var/backups/invz-<zone>/<sha12>-<utc>.sqlite, root's), or any other fork/ultra/userdata.py makes. Run with python3 -I,
# as a user who can read it:
#
#   metrics.py <snapshot> [--days N]    the N days (7) to the newest time the snapshot holds
#   metrics.py - [--days N]             the snapshot on stdin, read into memory: nothing is written
#
# Root never parses it. As switch.sh checks a snapshot, root opens the file and a walled dynamic user reads it, from root's
# copy of this script (installed beside userdata.py; fork/ultra/runner/drift.sh names it when it differs):
#   systemd-run --quiet --pipe --wait --collect -p DynamicUser=yes -p PrivateNetwork=yes -p ProtectSystem=strict \
#     -p ProtectHome=yes -p NoNewPrivileges=yes -p RuntimeMaxSec=600 -p MemoryMax=4G \
#     python3 -I /usr/local/lib/invz/metrics.py - < /var/backups/invz-<zone>/<sha12>-<utc>.sqlite
#
# It prints aggregates (counts, sums and ratios), never an id, a title, a repository or any text. It reads the columns its
# queries name and, of a row's payload, the JSON paths they name: SQLite's JSON functions hand back named metadata, so a
# payload (a message's text, a pull request's title, an answer) never leaves the database. The database opens read-only
# and immutable, and one with a -wal beside it is a live one, which it refuses. fork/ultra/metrics.test.ts holds it to this.
#
#   a task           a thread its project lists (no subagent, side chat or workflow step), not deleted; the threads under it
#                    (subagents, side chats) are its family. A bot's run (workflow "bot") is a task too, on its own lines:
#                    its thread is a workflow step; completed when the run ended completed, its asks its interventions.
#                    The owner's message to a bot room starts bot work, as a first prompt does: its own line
#   completed        A: settled in the window. B: the family's last run ended completed in the window, and none ran in the
#                    window's last hour. Settling is a person's tidying up, so A alone undercounts where they don't
#   merged           its last merged pull request merged in the window
#   an intervention  a prompt a person typed (web or mobile, not a schedule's) after its thread's first, or a request that
#                    waited on a person, as the milestones count needing input (apps/server/src/milestones/
#                    OrchestrationMilestones.ts), made in the window; or a workflow's ask answered in the window, by a
#                    person or an agent (not told apart, so it errs high); a pull request watch's wake is not one. An ask
#                    that expired unanswered is counted beside them, as a stall
#   unattended       per family, the time its runs that started and ended worked, together, less the time they waited
#                    on a person; a rolled-back run's work is left out, as the rollback writes its own time as its end
#   running          a run that never ended, asked for within a day of the window's end; an older one is stale
#   $ per merged     the cost each of the family's agent sessions reported in USD, an ACP agent's cumulative usage_update.
#                    A handoff within one native session repeats its cost on the next provider thread
#                    (packages/provider-core/src/server/handoffBudget.ts), so each session counts once, at its highest
import argparse
import collections
import datetime
import pathlib
import re
import sqlite3
import sys

APPROVALS = {"command", "file-read", "file-change", "permission"}
QUESTIONS = {"user_input", "mcp-elicitation"}
SETTLED = {"completed", "failed", "interrupted", "cancelled"}
# A run that never ended, asked for longer ago than this before the window's end, was abandoned: it counts as stale.
STALE = datetime.timedelta(hours=24)
PERSON = {"web", "mobile"}

# Every column a query reads; one a snapshot lacks is a schema this script doesn't know, and it stops.
COLUMNS = {
    "orchestration_v2_projection_threads": ("thread_id", "deleted_at", "payload_json"),
    "orchestration_v2_projection_messages": ("message_id", "thread_id", "role", "created_at", "payload_json"),
    "orchestration_v2_projection_runs": ("thread_id", "status", "requested_at", "completed_at", "payload_json"),
    "orchestration_v2_projection_runtime_requests": ("thread_id", "kind", "created_at", "resolved_at"),
    "orchestration_v2_projection_provider_threads": ("thread_id", "payload_json"),
    "workflow_runs": ("run_id", "workflow", "status", "ended_at"),
    "workflow_steps": ("run_id", "name", "kind", "status", "ended_at", "result_json"),
}

# An ask's kind is in its wait's request, which the server deletes before the step completes (apps/server/src/workflows/
# workflow.ts), so its step's name tells it, as fork/workflows names its asks (fork/ultra/metrics.test.ts holds every ask
# there to this table). A name the table doesn't know counts as "other".
ASK_NAMES = (
    (re.compile(r"(?:.*/)?after/\d+"), "checks"),
    (re.compile(r"(?:.*/)?conflict/\d+"), "conflict"),
    (re.compile(r"fix-it"), "fix"),
    (re.compile(r"(?:.*/)?ready"), "merge"),
    (re.compile(r"approve/\d+"), "plan"),
    (re.compile(r"(?:.*/)?stall(?:/\d+)?/ask"), "stall"),
    (re.compile(r"ask/\d+"), "question"),
    (re.compile(r"spend|(?:.*/)?spend/ask|split/\d+/ask|parts/[^/]+/\d+/ask"), "spend"),
)

TABLES = """
SELECT name FROM sqlite_master WHERE type = 'table'
"""
THREADS = """
SELECT thread_id,
       json_type(payload_json, '$.lineage'),
       json_extract(payload_json, '$.lineage.parentThreadId'),
       json_extract(payload_json, '$.lineage.relationshipToParent'),
       json_extract(payload_json, '$.lineage.sideChat'),
       json_extract(payload_json, '$.lineage.workflowStep'),
       json_extract(payload_json, '$.settledAt'),
       (SELECT max(json_extract(p.value, '$.snapshot.mergedAt'))
          FROM json_each(payload_json, '$.pullRequests') AS p
         WHERE json_extract(p.value, '$.snapshot.state') = 'merged')
  FROM orchestration_v2_projection_threads
 WHERE deleted_at IS NULL AND json_valid(payload_json)
"""
MESSAGES = """
SELECT thread_id,
       created_at,
       message_id LIKE 'message:pr-watch:%',
       json_extract(payload_json, '$.createdBy'),
       json_extract(payload_json, '$.creationSource'),
       json_type(payload_json, '$.scheduledTaskId') IS NOT NULL,
       message_id LIKE 'workflow-post:%' AND thread_id LIKE 'bot-room:%'
  FROM orchestration_v2_projection_messages
 WHERE role = 'user' AND json_valid(payload_json)
"""
RUNS = """
SELECT thread_id,
       status,
       requested_at,
       completed_at,
       json_extract(payload_json, '$.workStartedAt'),
       json_extract(payload_json, '$.startedAt')
  FROM orchestration_v2_projection_runs
 WHERE json_valid(payload_json)
"""
REQUESTS = """
SELECT thread_id, kind, created_at, resolved_at
  FROM orchestration_v2_projection_runtime_requests
"""
SESSIONS = """
SELECT thread_id,
       json_extract(payload_json, '$.nativeThreadRef.driver'),
       json_extract(payload_json, '$.nativeThreadRef.nativeId'),
       json_extract(payload_json, '$.contextUsage.cost.amount'),
       json_extract(payload_json, '$.contextUsage.cost.currency')
  FROM orchestration_v2_projection_provider_threads
 WHERE thread_id IS NOT NULL AND json_valid(payload_json)
"""
ASKS = """
SELECT s.run_id,
       s.name,
       s.ended_at,
       json_valid(s.result_json),
       CASE WHEN json_valid(s.result_json) THEN json_type(s.result_json, '$.choice') END,
       CASE WHEN json_valid(s.result_json) THEN json_type(s.result_json, '$.withdrawn') END,
       s.result_json IS NULL
  FROM workflow_steps AS s
 WHERE s.kind = 'ask' AND s.status = 'completed'
"""
BOT_RUNS = """
SELECT run_id, status, ended_at FROM workflow_runs WHERE workflow = 'bot'
"""
NOT_JSON = """
SELECT count(*) FROM {table} WHERE NOT json_valid(payload_json)
"""
MIGRATION = """
SELECT max(migration_id) FROM effect_sql_migrations
"""


def ask_kind(name):
    """An ask's kind, from its step's name."""
    for pattern, kind in ASK_NAMES:
        if isinstance(name, str) and pattern.fullmatch(name):
            return kind
    return "other"


def fail(message):
    print(f"metrics: {message}", file=sys.stderr)
    sys.exit(1)


def when(value):
    """An ISO-8601 time as an aware datetime; None for anything else."""
    if not isinstance(value, str) or not value:
        return None
    try:
        moment = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=datetime.timezone.utc)


def union(spans):
    """The (start, end) spans as sorted spans that don't overlap."""
    out = []
    for start, end in sorted(spans):
        if out and start <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], end))
        else:
            out.append((start, end))
    return out


def seconds(spans):
    return sum((end - start).total_seconds() for start, end in spans)


def overlap(a, b):
    """How many seconds two lists of sorted spans that don't overlap among themselves share."""
    total, i, j = 0.0, 0, 0
    while i < len(a) and j < len(b):
        start, end = max(a[i][0], b[j][0]), min(a[i][1], b[j][1])
        if start < end:
            total += (end - start).total_seconds()
        if a[i][1] < b[j][1]:
            i += 1
        else:
            j += 1
    return total


def count(n, one, many):
    return f"{n} {one if n == 1 else many}"


def ratio(numerator, denominator, shown, places):
    """A ratio with what it divides, so it can be checked by hand."""
    value = f"{numerator / denominator:.{places}f}" if denominator else "n/a"
    return f"{shown} / {denominator} = {value}"


FOOTER = [
    "cost: each agent session at its highest reported cumulative cost, once; a task's sessions added up",
    "not counted: an agent answering a request with t3_pending_request counts as a person; a person's Stop or rollback"
    " is no intervention, and a rolled-back run's work is left out; only ACP agents report a cost",
    "an ask's kind: its step's name as fork/workflows names it, else other",
]


def report(db, days):
    tables = {row[0] for row in db.execute(TABLES)}
    for table, columns in COLUMNS.items():
        if table not in tables:
            fail(f"no {table}: a schema this script doesn't know")
        present = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
        for column in columns:
            if column not in present:
                fail(f"{table} has no {column}: a schema this script doesn't know")

    threads = db.execute(THREADS).fetchall()
    messages = db.execute(MESSAGES).fetchall()
    runs = db.execute(RUNS).fetchall()
    requests = db.execute(REQUESTS).fetchall()
    sessions = db.execute(SESSIONS).fetchall()
    asks = db.execute(ASKS).fetchall()
    bot_runs = db.execute(BOT_RUNS).fetchall()
    if threads and all(row[1] is None for row in threads):
        fail("no thread has a lineage: a schema this script doesn't know")
    if messages and all(row[3] is None for row in messages):
        fail("no message says who created it: a schema this script doesn't know")
    left_out = sum(
        db.execute(NOT_JSON.format(table=table)).fetchone()[0]
        for table, columns in COLUMNS.items()
        if "payload_json" in columns
    ) + sum(1 for ask in asks if not ask[6] and ask[3] == 0)
    migration = db.execute(MIGRATION).fetchone()[0] if "effect_sql_migrations" in tables else None

    parents, tasks, settled, merged = {}, set(), {}, {}
    for thread, _, parent, relationship, side_chat, workflow_step, settled_at, merged_at in threads:
        parents[thread] = parent
        if relationship != "subagent" and not side_chat and not workflow_step:
            tasks.add(thread)
            settled[thread] = when(settled_at)
            merged[thread] = when(merged_at)

    families = {}

    def family(thread):
        """The task a thread works for: itself, or the nearest task above it; None for none."""
        seen = []
        while thread is not None and thread in parents and thread not in families and thread not in seen:
            if thread in tasks:
                families[thread] = thread
                break
            seen.append(thread)
            thread = parents[thread]
        found = families.get(thread) if thread is not None else None
        for each in seen:
            families[each] = found
        return found

    times = [settled[thread] for thread in tasks] + [merged[thread] for thread in tasks]
    times += [when(row[1]) for row in messages] + [when(row[2]) for row in runs] + [when(row[3]) for row in runs]
    times += [when(row[2]) for row in requests] + [when(row[3]) for row in requests]
    times += [when(row[2]) for row in asks]
    times = [moment for moment in times if moment is not None]
    if not times:
        fail("nothing in the snapshot has a time: no history to count")
    end = max(times)
    start = end - datetime.timedelta(days=days)
    quiet = end - datetime.timedelta(hours=1)
    within = lambda moment: moment is not None and start <= moment <= end

    first = {}
    for index, (thread, created_at, *_) in enumerate(messages):
        moment = when(created_at)
        if moment is not None and (thread not in first or (moment, index) < first[thread]):
            first[thread] = (moment, index)
    prompts = wakes = rooms = 0
    for index, (thread, created_at, wake, created_by, source, scheduled, posted) in enumerate(messages):
        moment = when(created_at)
        # A user post to a keeper-less bot room (keeperlessRoomGuard.ts names the room): the owner's bots.send, or a
        # workflow's own user post, not told apart. Room activity that may or may not start a bot; not an intervention.
        if posted and created_by == "user" and not scheduled and within(moment):
            rooms += 1
        if family(thread) is None or not within(moment):
            continue
        if wake:
            wakes += 1
        elif created_by == "user" and source in PERSON and not scheduled and first[thread][1] != index:
            prompts += 1

    work, last, running, stale = collections.defaultdict(list), {}, set(), 0
    for thread, status, requested_at, completed_at, work_started_at, started_at in runs:
        owner = family(thread)
        requested, ended = when(requested_at), when(completed_at)
        if owner is None or requested is None or requested > end:
            continue
        if status == "rolled_back" and ended is not None:
            # A rollback writes its own time as completedAt: the run ended, but when it stopped working is lost.
            last[owner] = max(last.get(owner, (ended, status)), (ended, status))
            continue
        if ended is None or status not in SETTLED:
            if requested >= end - STALE:
                running.add(owner)
            else:
                stale += 1
            continue
        last[owner] = max(last.get(owner, (ended, status)), (ended, status))
        began = when(work_started_at) or when(started_at)
        if began is not None and max(began, start) < min(ended, end):
            work[owner].append((max(began, start), min(ended, end)))

    waits = collections.defaultdict(list)
    kinds = collections.Counter()
    for thread, kind, created_at, resolved_at in requests:
        owner = family(thread)
        asked = when(created_at)
        if owner is None or asked is None or (kind not in APPROVALS and kind not in QUESTIONS):
            continue
        if within(asked):
            kinds[kind] += 1
        began, ended = max(asked, start), min(when(resolved_at) or end, end)
        if began < ended:
            waits[owner].append((began, ended))

    unattended = 0.0
    for owner, spans in work.items():
        worked = union(spans)
        unattended += seconds(worked) - overlap(worked, union(waits[owner]))
    minutes = unattended / 60

    settled_tasks = {thread for thread in tasks if within(settled[thread])}
    finished_tasks = {
        owner
        for owner, (ended, status) in last.items()
        if owner not in running and status == "completed" and start <= ended <= quiet
    }
    neither = (set(work) | running) - settled_tasks - finished_tasks
    merged_tasks = [thread for thread in tasks if within(merged[thread])]

    costs = collections.defaultdict(dict)
    for index, (thread, driver, native_id, amount, currency) in enumerate(sessions):
        owner = family(thread)
        if owner is None or isinstance(amount, bool) or not isinstance(amount, (int, float)):
            continue
        if not isinstance(currency, str) or currency.strip().upper() != "USD":
            continue
        key = (driver, native_id) if native_id else ("row", index)
        costs[owner][key] = max(costs[owner].get(key, 0.0), float(amount))
    priced = [thread for thread in merged_tasks if costs[thread]]
    dollars = sum(sum(costs[thread].values()) for thread in priced)
    unpriced = len(merged_tasks) - len(priced)

    # A bot's run is a task of its own: its thread is a workflow step, which counts as no task above.
    bot_tasks = {run for run, status, ended_at in bot_runs if status == "completed" and within(when(ended_at))}
    answered, expired, bot_answered = collections.Counter(), 0, 0
    for run, name, ended_at, valid, choice, withdrawn, missing in asks:
        if not within(when(ended_at)):
            continue
        # Asked outright: json_valid(NULL) is 0 on some SQLite builds, NULL on others.
        if missing:
            expired += 1
        elif valid and choice == "text" and withdrawn is None:
            answered[ask_kind(name)] += 1
            bot_answered += run in bot_tasks

    waited = sum(kinds.values())
    replies = sum(answered.values())
    interventions = prompts + waited + replies
    by_kind = ", ".join(f"{kind} {n}" for kind, n in sorted(kinds.items()))
    by_ask = ", ".join(f"{kind} {n}" for kind, n in sorted(answered.items()))
    lines = [
        f"schema: migration {migration if migration is not None else 'unknown'}",
        f"window: {days} days to {end.astimezone(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}",
        f"completed tasks, A (settled in the window): {len(settled_tasks)}",
        f"completed tasks, B (last run completed in the window, then an hour without one): {len(finished_tasks)}",
        f"task families at work in the window that neither counts: {len(neither)}",
        f"stale runs (never ended, asked for over a day before the window's end): {stale}",
        f"interventions: {interventions} = {count(prompts, 'prompt from a person', 'prompts from a person')}"
        f" + {count(waited, 'wait on a person', 'waits on a person')}{f' ({by_kind})' if by_kind else ''}"
        f" + {count(replies, 'answered ask', 'answered asks')} (a person or an agent, not told apart)"
        f"{f' ({by_ask})' if by_ask else ''}",
        f"workflow asks that expired unanswered: {expired}",
        f"interventions per completed task, A: {ratio(interventions, len(settled_tasks), interventions, 2)}",
        f"interventions per completed task, B: {ratio(interventions, len(finished_tasks), interventions, 2)}",
        f"completed bot tasks (bot workflow runs that ended completed in the window): {len(bot_tasks)}",
        f"answered asks of those bot tasks: {bot_answered}",
        f"user posts to bot rooms (recorded room activity, the owner's or a workflow's; not counted as interventions): {rooms}",
        f"user posts to bot rooms per bot task: {ratio(rooms, len(bot_tasks), rooms, 2)}",
        "interventions per completed task, A with bot tasks:"
        f" {ratio(interventions, len(settled_tasks) + len(bot_tasks), interventions, 2)}",
        "interventions per completed task, B with bot tasks:"
        f" {ratio(interventions, len(finished_tasks) + len(bot_tasks), interventions, 2)}",
        f"agent minutes unattended: {minutes:.0f}",
        f"minutes unattended per intervention: {ratio(minutes, interventions, f'{minutes:.0f}', 1)}",
        f"automatic wakes from pull request watches: {wakes}",
        f"merged tasks: {len(merged_tasks)} ({len(priced)} {'reports' if len(priced) == 1 else 'report'} a cost in USD,"
        f" {unpriced} {'doesn' if unpriced == 1 else 'don'}'t)",
        f"$ per merged task: {ratio(dollars, len(priced), f'{dollars:.2f}', 2)} (USD, of those that report a cost)",
    ]
    if left_out:
        lines.append(f"rows left out, their payload not JSON: {left_out}")
    lines += FOOTER
    print("\n".join(lines))


def main():
    parser = argparse.ArgumentParser(prog="metrics.py", description="The unattended loop's numbers from a snapshot.")
    parser.add_argument("snapshot")
    parser.add_argument("--days", type=int, default=7)
    args = parser.parse_args()
    if args.days < 1:
        fail("--days is a number of days, 1 or more")
    if args.snapshot != "-":
        path = pathlib.Path(args.snapshot)
        if not path.is_file():
            fail(f"no database at {args.snapshot}")
        if pathlib.Path(f"{path}-wal").exists():
            fail(f"{args.snapshot} has a -wal beside it: a live database, not a snapshot")
    try:
        if args.snapshot == "-":
            db = sqlite3.connect(":memory:")
            db.deserialize(sys.stdin.buffer.read())
            db.execute("PRAGMA query_only = ON")
        else:
            db = sqlite3.connect(f"{path.absolute().as_uri()}?mode=ro&immutable=1", uri=True)
        try:
            report(db, args.days)
        finally:
            db.close()
    except sqlite3.Error as error:
        fail(f"the snapshot can't be read: {error}")


if __name__ == "__main__":
    main()
