// Run: node --test fork/ultra/metrics.test.ts
// The unattended loop's numbers (fork/ultra/metrics.py) from a stand-in snapshot whose answers are known: what it counts,
// what it leaves out, that nothing a row says reaches its output, that it reads only the metadata it names, and that it
// refuses a live database or a schema it doesn't know rather than print zeros.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTest from "node:test";

const SCRIPT = NodePath.join(import.meta.dirname, "metrics.py");
/** In every id and every text of the stand-in, so the output may never hold it. */
const SECRET = "zz-secret";
const ROOM = `bot-room:${SECRET}-room`;
/** A bot room's id keeps its `bot-room:` prefix, which marks it; every other thread's starts with the secret. */
const threadId = (thread: string) =>
  thread.startsWith("bot-room:") ? thread : `${SECRET}-${thread}`;

const SCHEMA = `
CREATE TABLE orchestration_v2_projection_threads (
  thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL);
CREATE TABLE orchestration_v2_projection_messages (
  message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, node_id TEXT, role TEXT NOT NULL,
  streaming INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL,
  search_text TEXT);
CREATE TABLE orchestration_v2_projection_runs (
  run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, provider TEXT NOT NULL,
  provider_thread_id TEXT, status TEXT NOT NULL, requested_at TEXT NOT NULL, completed_at TEXT,
  payload_json TEXT NOT NULL);
CREATE TABLE orchestration_v2_projection_runtime_requests (
  runtime_request_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, node_id TEXT NOT NULL, provider_turn_id TEXT,
  kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT, payload_json TEXT NOT NULL);
CREATE TABLE orchestration_v2_projection_provider_threads (
  provider_thread_id TEXT PRIMARY KEY, thread_id TEXT, owner_node_id TEXT, provider TEXT NOT NULL,
  provider_session_id TEXT, status TEXT NOT NULL, first_run_ordinal INTEGER, last_run_ordinal INTEGER,
  updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);
CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY, created_at TEXT, name TEXT);
CREATE TABLE workflow_runs (
  run_id TEXT PRIMARY KEY, workflow TEXT NOT NULL, version INTEGER NOT NULL, engine_tag TEXT NOT NULL,
  idempotency_key TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, detail TEXT, result_json TEXT,
  pauses INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, ended_at TEXT,
  input_json TEXT, parent_run_id TEXT, parent_wait TEXT, held INTEGER NOT NULL DEFAULT 0, engine_pruned_at TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]');
CREATE TABLE workflow_steps (
  run_id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL,
  detail TEXT, thread_id TEXT, started_at TEXT NOT NULL, ended_at TEXT, environment_id TEXT, result_json TEXT,
  said TEXT, turn_id TEXT, PRIMARY KEY (run_id, name));
CREATE TABLE workflow_waits (
  run_id TEXT NOT NULL, name TEXT NOT NULL, workflow TEXT NOT NULL, token TEXT NOT NULL, key TEXT,
  schema_json TEXT NOT NULL, request_json TEXT, deadline TEXT, opened_at TEXT NOT NULL, signalled_at TEXT,
  watch_json TEXT, woke_json TEXT, PRIMARY KEY (run_id, name));
`;

const at = (day: string, time: string) => `2026-${day}T${time}:00.000Z`;

const pullRequest = (state: "open" | "merged", mergedAt: string | null) => ({
  host: "github.com",
  repository: `${SECRET}-org/${SECRET}-repo`,
  number: 7,
  url: `https://github.com/${SECRET}-org/${SECRET}-repo/pull/7`,
  source: "agent",
  linkedAt: at("12-01", "08:00"),
  snapshot: {
    state,
    title: `${SECRET} pull request title`,
    headBranch: `${SECRET}-branch`,
    baseBranch: "main",
    isDraft: false,
    updatedAt: null,
    syncedAt: at("12-01", "08:00"),
    mergedAt,
  },
  stack: null,
});

interface Thread {
  readonly id: string;
  readonly root?: string;
  readonly subagent?: boolean;
  readonly sideChat?: boolean;
  readonly settledAt?: string;
  readonly deleted?: boolean;
  readonly mergedAt?: string;
  readonly payload?: string;
}

// A week to 12-06 12:00, its numbers worked by hand: A settles t1-t3, B finishes t1 and t10 (past a rollback and a stale
// run), t5 and t9 work in neither; t1 waits 15 of 70 minutes; t3's run never started; a handoff repeats t1's cost.
function snapshot(options: { readonly drop?: string; readonly noCreatedBy?: boolean } = {}) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-metrics-"));
  const path = NodePath.join(dir, "snapshot.sqlite");
  const db = new NodeSqlite.DatabaseSync(path);
  db.exec(SCHEMA);
  const threads: ReadonlyArray<Thread> = [
    { id: "t1", settledAt: at("12-05", "10:00"), mergedAt: at("12-05", "09:00") },
    { id: "s1", root: "t1", subagent: true },
    { id: "t2", settledAt: at("12-04", "10:00"), mergedAt: at("12-04", "09:30") },
    { id: "t3", settledAt: at("12-03", "11:00") },
    { id: "t4", settledAt: at("11-20", "10:00"), mergedAt: at("11-20", "09:00") },
    { id: "t5" },
    { id: "t6", settledAt: at("12-02", "11:00"), mergedAt: at("12-02", "10:45"), deleted: true },
    { id: "t7", root: "t5", sideChat: true, settledAt: at("12-02", "12:00") },
    { id: "t8", payload: `not json ${SECRET}` },
    { id: "t9" },
    { id: "t10" },
    { id: ROOM },
  ];
  const insertThread = db.prepare(
    "INSERT INTO orchestration_v2_projection_threads VALUES (?, 'project', ?, ?, ?, NULL, ?, ?)",
  );
  for (const thread of threads) {
    const id = threadId(thread.id);
    const root = threadId(thread.root ?? thread.id);
    const payload = {
      id,
      title: `${SECRET} thread title`,
      lineage: {
        parentThreadId: thread.root === undefined ? null : root,
        relationshipToParent: thread.subagent === true ? "subagent" : null,
        rootThreadId: root,
        ...(thread.sideChat === true ? { sideChat: true } : {}),
      },
      createdBy: "user",
      creationSource: "web",
      settledOverride: thread.settledAt === undefined ? null : "settled",
      settledAt: thread.settledAt ?? null,
      pullRequests:
        thread.mergedAt === undefined
          ? [pullRequest("open", null)]
          : [pullRequest("open", null), pullRequest("merged", thread.mergedAt)],
    };
    insertThread.run(
      id,
      `${SECRET} thread title`,
      at("11-01", "08:00"),
      at("12-06", "12:00"),
      thread.deleted === true ? at("12-06", "09:00") : null,
      thread.payload ?? JSON.stringify(payload),
    );
  }
  const insertMessage = db.prepare(
    "INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, NULL, NULL, ?, 0, ?, ?, ?, ?)",
  );
  const message = (
    id: string,
    thread: string,
    createdAt: string,
    createdBy: string,
    creationSource: string,
    extra: Record<string, unknown> = {},
    role = "user",
  ) =>
    insertMessage.run(
      id,
      threadId(thread),
      role,
      createdAt,
      createdAt,
      JSON.stringify({
        id,
        role,
        text: `${SECRET} message text`,
        ...(options.noCreatedBy === true ? {} : { createdBy }),
        creationSource,
        ...extra,
      }),
      `${SECRET} search text`,
    );
  message(`${SECRET}-m-t1-1`, "t1", at("12-05", "08:00"), "user", "web");
  message(`${SECRET}-m-t1-a`, "t1", at("12-05", "08:05"), "agent", "provider", {}, "assistant");
  message(`${SECRET}-m-t1-2`, "t1", at("12-05", "08:30"), "user", "mobile");
  message(`${SECRET}-m-t1-3`, "t1", at("12-05", "08:40"), "agent", "mcp");
  message(`${SECRET}-m-s1-1`, "s1", at("12-05", "08:49"), "agent", "provider");
  message(`message:pr-watch:${SECRET}-1`, "t1", at("12-05", "09:30"), "agent", "server");
  message(`${SECRET}-m-t2-1`, "t2", at("12-04", "08:00"), "agent", "mcp");
  message(`${SECRET}-m-t2-2`, "t2", at("12-04", "08:20"), "user", "web");
  message(`${SECRET}-m-t3-1`, "t3", at("12-03", "10:00"), "user", "web");
  message(`${SECRET}-m-t3-2`, "t3", at("12-03", "10:30"), "user", "server", {
    scheduledTaskId: `${SECRET}-task`,
  });
  message(`${SECRET}-m-t4-1`, "t4", at("11-10", "09:00"), "user", "web");
  message(`${SECRET}-m-t4-2`, "t4", at("11-10", "10:00"), "user", "web");
  message(`${SECRET}-m-t5-1`, "t5", at("11-28", "09:00"), "user", "web");
  message(`${SECRET}-m-t5-2`, "t5", at("12-06", "12:00"), "user", "web");
  message(`${SECRET}-m-t6-1`, "t6", at("12-02", "09:00"), "user", "web");
  message(`${SECRET}-m-t6-2`, "t6", at("12-02", "09:30"), "user", "web");
  message(`${SECRET}-m-t9-1`, "t9", at("12-06", "11:00"), "user", "web");
  message(`${SECRET}-m-t10-1`, "t10", at("12-04", "13:00"), "agent", "mcp");
  // A keeper-less bot room: bots.send posts the owner's message run-lessly, recorded as room activity; a bot's report, a
  // schedule's post and a custom workflow's user post to an ordinary thread (c1) aren't the owner's room messages.
  message(`workflow-post:${SECRET}-r1`, ROOM, at("12-03", "09:00"), "user", "server");
  message(`workflow-post:${SECRET}-r2`, ROOM, at("12-05", "15:00"), "user", "server");
  message(`workflow-post:${SECRET}-r0`, ROOM, at("11-20", "09:00"), "user", "server");
  message(
    `workflow-post:${SECRET}-r3`,
    ROOM,
    at("12-03", "13:40"),
    "agent",
    "server",
    {},
    "assistant",
  );
  message(`workflow-post:${SECRET}-r4`, ROOM, at("12-04", "09:00"), "user", "server", {
    scheduledTaskId: `${SECRET}-task`,
  });
  message(`workflow-post:${SECRET}-c1`, "t9", at("12-06", "11:30"), "user", "server");
  const insertRun = db.prepare(
    "INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, 1, 'acp', NULL, ?, ?, ?, ?)",
  );
  const run = (
    id: string,
    thread: string,
    status: string,
    requestedAt: string,
    startedAt: string | null,
    completedAt: string | null,
    workStartedAt?: string,
  ) =>
    insertRun.run(
      `${SECRET}-${id}`,
      `${SECRET}-${thread}`,
      status,
      requestedAt,
      completedAt,
      JSON.stringify({
        id,
        status,
        requestedAt,
        startedAt,
        completedAt,
        ...(workStartedAt === undefined ? {} : { workStartedAt }),
        output: `${SECRET} output`,
      }),
    );
  run(
    "r-t1-1",
    "t1",
    "completed",
    at("12-05", "08:00"),
    at("12-05", "08:00"),
    at("12-05", "08:41"),
    at("12-05", "08:01"),
  );
  run(
    "r-t1-2",
    "t1",
    "completed",
    at("12-05", "08:41"),
    at("12-05", "08:42"),
    at("12-05", "09:12"),
  );
  run(
    "r-s1-1",
    "s1",
    "completed",
    at("12-05", "08:49"),
    at("12-05", "08:50"),
    at("12-05", "09:10"),
  );
  run("r-t2-1", "t2", "failed", at("12-04", "08:00"), at("12-04", "08:00"), at("12-04", "09:00"));
  run("r-t3-1", "t3", "interrupted", at("12-03", "10:00"), null, at("12-03", "10:15"));
  run(
    "r-t4-1",
    "t4",
    "completed",
    at("11-20", "08:00"),
    at("11-20", "08:00"),
    at("11-20", "09:00"),
  );
  run(
    "r-t5-1",
    "t5",
    "completed",
    at("11-29", "11:00"),
    at("11-29", "11:00"),
    at("11-29", "13:00"),
  );
  run("r-t5-2", "t5", "running", at("12-06", "11:50"), at("12-06", "11:50"), null);
  run(
    "r-t6-1",
    "t6",
    "completed",
    at("12-02", "10:00"),
    at("12-02", "10:00"),
    at("12-02", "10:30"),
  );
  run(
    "r-t9-1",
    "t9",
    "completed",
    at("12-06", "11:00"),
    at("12-06", "11:00"),
    at("12-06", "11:30"),
  );
  run(
    "r-t10-0",
    "t10",
    "rolled_back",
    at("12-04", "12:00"),
    at("12-04", "12:00"),
    at("12-04", "12:30"),
  );
  run("r-t10-9", "t10", "waiting", at("12-04", "15:00"), at("12-04", "15:00"), null);
  run(
    "r-t10-1",
    "t10",
    "completed",
    at("12-04", "13:00"),
    at("12-04", "13:00"),
    at("12-04", "14:00"),
  );
  const insertRequest = db.prepare(
    "INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?, ?, 'node', NULL, ?, ?, ?, ?, ?)",
  );
  const request = (
    id: string,
    thread: string,
    kind: string,
    status: string,
    createdAt: string,
    resolvedAt: string | null,
  ) =>
    insertRequest.run(
      `${SECRET}-${id}`,
      `${SECRET}-${thread}`,
      kind,
      status,
      createdAt,
      resolvedAt,
      JSON.stringify({
        id,
        kind,
        status,
        answers: { question: `${SECRET} answer` },
        feedback: `${SECRET} feedback`,
      }),
    );
  request("q-t1-1", "t1", "command", "resolved", at("12-05", "08:45"), at("12-05", "08:50"));
  request("q-s1-1", "s1", "user_input", "resolved", at("12-05", "08:55"), at("12-05", "09:05"));
  request(
    "q-t2-1",
    "t2",
    "dynamic_tool_call",
    "resolved",
    at("12-04", "08:30"),
    at("12-04", "08:31"),
  );
  request("q-t3-1", "t3", "auth_refresh", "resolved", at("12-03", "10:05"), at("12-03", "10:06"));
  request("q-t4-1", "t4", "permission", "resolved", at("11-15", "08:00"), at("11-15", "08:10"));
  request("q-t5-1", "t5", "mcp-elicitation", "expired", at("12-06", "11:00"), at("12-06", "11:30"));
  request("q-t6-1", "t6", "command", "resolved", at("12-02", "10:05"), at("12-02", "10:10"));
  const insertProviderThread = db.prepare(
    "INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, NULL, 'acp', NULL, 'idle', 1, 1, ?, ?)",
  );
  const providerThread = (
    id: string,
    thread: string,
    session: string | null,
    cost: { readonly amount: number; readonly currency: string } | null,
  ) =>
    insertProviderThread.run(
      `${SECRET}-${id}`,
      `${SECRET}-${thread}`,
      at("12-05", "10:00"),
      JSON.stringify({
        id,
        nativeThreadRef:
          session === null
            ? null
            : { driver: "acp", nativeId: `${SECRET}-${session}`, strength: "strong" },
        contextUsage: cost === null ? null : { usedTokens: 10, cost },
        nativeMetadata: { title: `${SECRET} native title` },
      }),
    );
  providerThread("p1", "t1", "session-1", { amount: 2, currency: "USD" });
  providerThread("p2", "t1", "session-1", { amount: 3, currency: "USD" });
  providerThread("p3", "s1", "session-2", { amount: 1.5, currency: "USD" });
  providerThread("p4", "t2", "session-3", null);
  providerThread("p5", "t2", "session-4", { amount: 9, currency: "EUR" });
  providerThread("p6", "t4", "session-5", { amount: 50, currency: "USD" });
  providerThread("p7", "t6", "session-6", { amount: 100, currency: "USD" });
  // A workflow's questions: answered (by a person or an agent, not told apart), expired, withdrawn, open, out of the
  // window. A wait is deleted before its step completes (apps/server/src/workflows/workflow.ts), so a kind comes from
  // the step's name alone: the waits below, of steps that also completed, mustn't count.
  const insertStep = db.prepare(
    "INSERT INTO workflow_steps VALUES (?, ?, ?, ?, 1, ?, NULL, ?, ?, NULL, ?, NULL, NULL)",
  );
  const insertWait = db.prepare(
    "INSERT INTO workflow_waits VALUES (?, ?, 'team', ?, NULL, '{}', ?, NULL, ?, NULL, NULL, NULL)",
  );
  const answered = (choice: string) =>
    JSON.stringify({
      choice,
      reason: `${SECRET} reason`,
      answeredBy: `${SECRET} person`,
      answeredAt: at("12-05", "11:00"),
    });
  const step = (
    run: string,
    name: string,
    kind: string,
    status: string,
    endedAt: string | null,
    result: string | null,
  ) =>
    insertStep.run(
      `${SECRET}-${run}`,
      name,
      kind,
      status,
      `${SECRET} detail`,
      at("12-01", "08:00"),
      endedAt,
      result,
    );
  step("w1", "gate/1/after/1", "ask", "completed", at("12-05", "11:00"), answered("retry"));
  step("w1", "t2/stall/ask", "ask", "completed", at("12-05", "12:00"), answered("go on"));
  step("w2", "ready", "ask", "completed", at("12-04", "11:00"), answered("leave it to you"));
  step("w3", `${SECRET}-question`, "ask", "completed", at("12-03", "11:00"), answered("yes"));
  insertWait.run(
    `${SECRET}-w3`,
    `${SECRET}-question`,
    `${SECRET}-token`,
    JSON.stringify({
      title: `${SECRET} question title`,
      choices: ["yes"],
      kind: "spend",
    }),
    at("12-03", "10:00"),
  );
  step("w3", `${SECRET}-other`, "ask", "completed", at("12-03", "12:00"), answered("yes"));
  // A kind the script doesn't know is the workflow's own text: it counts as other, and is never printed.
  step("w3", "ask/1", "ask", "completed", at("12-03", "13:00"), answered("yes"));
  insertWait.run(
    `${SECRET}-w3`,
    "ask/1",
    `${SECRET}-token-2`,
    JSON.stringify({
      title: `${SECRET} question title`,
      choices: ["yes"],
      kind: `${SECRET}-kind`,
    }),
    at("12-03", "12:30"),
  );
  step("w4", "split/2/ask", "ask", "completed", at("12-02", "11:00"), null);
  step(
    "w4",
    "split/3/ask",
    "ask",
    "completed",
    at("12-02", "12:00"),
    JSON.stringify({ withdrawn: true }),
  );
  step("w4", "split/4/ask", "ask", "running", null, null);
  step("w4", "split/5/ask", "ask", "completed", at("12-02", "13:00"), `not json ${SECRET}`);
  step("w5", "after/1", "ask", "completed", at("11-20", "11:00"), answered("retry"));
  step("w5", "after/1/note", "step", "completed", at("12-05", "11:00"), answered("retry"));
  // Workflow runs: a bot's is a task of its own, its asks with it; the team's and the PR loop's are steps of a thread's.
  const insertWorkflowRun = db.prepare(
    "INSERT INTO workflow_runs (run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at," +
      " updated_at, ended_at, result_json, input_json) VALUES (?, ?, 1, 'v1', ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const workflowRun = (id: string, workflow: string, status: string, endedAt: string | null) =>
    insertWorkflowRun.run(
      `${SECRET}-${id}`,
      workflow,
      `${SECRET}-key-${id}`,
      `${SECRET} run title`,
      status,
      at("12-01", "08:00"),
      endedAt ?? at("12-01", "08:00"),
      endedAt,
      JSON.stringify({ answer: `${SECRET} answer` }),
      JSON.stringify({ text: `${SECRET} prompt` }),
    );
  workflowRun("w1", "team", "completed", at("12-05", "12:30"));
  workflowRun("w2", "pr-loop", "completed", at("12-04", "11:30"));
  workflowRun("w3", "bot", "completed", at("12-03", "13:30"));
  workflowRun("w4", "bot", "failed", at("12-02", "13:30"));
  workflowRun("w6", "bot", "completed", at("12-05", "16:00"));
  workflowRun("w7", "bot", "completed", at("11-20", "12:00"));
  // A bot run ending after everything else leaves the window where the other numbers put it.
  workflowRun("w8", "bot", "completed", at("12-07", "09:00"));
  const insertMigration = db.prepare("INSERT INTO effect_sql_migrations VALUES (?, ?, ?)");
  for (const id of [1, 2, 129]) insertMigration.run(id, at("11-01", "08:00"), `migration ${id}`);
  if (options.drop !== undefined) db.exec(options.drop);
  db.close();
  return { dir, path, done: () => NodeFS.rmSync(dir, { recursive: true, force: true }) };
}

const metrics = (path: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.spawnSync("python3", ["-I", SCRIPT, path, ...args], { encoding: "utf8" });

NodeTest.test("prints the loop's numbers for the week to the snapshot's newest time", () => {
  const fixture = snapshot();
  try {
    const result = metrics(fixture.path, "--days", "7");
    NodeAssert.equal(result.stderr, "");
    NodeAssert.equal(result.status, 0);
    NodeAssert.equal(
      result.stdout,
      [
        "schema: migration 129",
        "window: 7 days to 2026-12-06T12:00:00Z",
        "completed tasks, A (settled in the window): 3",
        "completed tasks, B (last run completed in the window, then an hour without one): 2",
        "task families at work in the window that neither counts: 2",
        "stale runs (never ended, asked for over a day before the window's end): 1",
        "interventions: 12 = 3 prompts from a person + 3 waits on a person (command 1, mcp-elicitation 1, user_input 1)" +
          " + 6 answered asks (a person or an agent, not told apart) (checks 1, merge 1, other 2, question 1, stall 1)",
        "workflow asks that expired unanswered: 1",
        "interventions per completed task, A: 12 / 3 = 4.00",
        "interventions per completed task, B: 12 / 2 = 6.00",
        "completed bot tasks (bot workflow runs that ended completed in the window): 2",
        "answered asks of those bot tasks: 3",
        "user posts to bot rooms (recorded room activity, the owner's or a workflow's; not counted as interventions): 2",
        "user posts to bot rooms per bot task: 2 / 2 = 1.00",
        "interventions per completed task, A with bot tasks: 12 / 5 = 2.40",
        "interventions per completed task, B with bot tasks: 12 / 4 = 3.00",
        "agent minutes unattended: 265",
        "minutes unattended per intervention: 265 / 12 = 22.1",
        "automatic wakes from pull request watches: 1",
        "merged tasks: 2 (1 reports a cost in USD, 1 doesn't)",
        "$ per merged task: 4.50 / 1 = 4.50 (USD, of those that report a cost)",
        "rows left out, their payload not JSON: 2",
        "cost: each agent session at its highest reported cumulative cost, once; a task's sessions added up",
        "not counted: an agent answering a request with t3_pending_request counts as a person; a person's Stop or rollback" +
          " is no intervention, and a rolled-back run's work is left out; only ACP agents report a cost",
        "an ask's kind: its step's name as fork/workflows names it, else other",
        "",
      ].join("\n"),
    );
    NodeAssert.ok(!`${result.stdout}${result.stderr}`.includes(SECRET));
    // Read from stdin, as a walled dynamic user reads root's snapshot, it says the same.
    const piped = NodeChildProcess.spawnSync("python3", ["-I", SCRIPT, "-", "--days", "7"], {
      input: NodeFS.readFileSync(fixture.path),
      encoding: "utf8",
    });
    NodeAssert.equal(piped.stderr, "");
    NodeAssert.equal(piped.stdout, result.stdout);
  } finally {
    fixture.done();
  }
});

NodeTest.test("reads only the columns and JSON paths it names, never a payload whole", () => {
  const source = NodeFS.readFileSync(SCRIPT, "utf8");
  const sql = [...source.matchAll(/"""([\s\S]*?)"""/g)]
    .map((match) => match[1]!)
    .filter((text) => /\bSELECT\b/i.test(text))
    .join("\n");
  NodeAssert.ok(sql.includes("FROM orchestration_v2_projection_messages"), "the queries are found");
  NodeAssert.ok(sql.includes("FROM workflow_steps"), "the asks' query is found");
  const paths = new Set([...sql.matchAll(/'(\$[^']*)'/g)].map((match) => match[1]));
  NodeAssert.deepEqual([...paths].sort(), [
    "$.choice",
    "$.contextUsage.cost.amount",
    "$.contextUsage.cost.currency",
    "$.createdBy",
    "$.creationSource",
    "$.lineage",
    "$.lineage.parentThreadId",
    "$.lineage.relationshipToParent",
    "$.lineage.sideChat",
    "$.lineage.workflowStep",
    "$.nativeThreadRef.driver",
    "$.nativeThreadRef.nativeId",
    "$.pullRequests",
    "$.scheduledTaskId",
    "$.settledAt",
    "$.snapshot.mergedAt",
    "$.snapshot.state",
    "$.startedAt",
    "$.withdrawn",
    "$.workStartedAt",
  ]);
  // A payload is only ever an argument of SQLite's JSON functions, and json_each's rows only of json_extract.
  // Or only asked whether there is one: an ask that expired has no result.
  for (const match of sql.matchAll(/payload_json|result_json|request_json/g)) {
    const before = sql.slice(Math.max(0, match.index - 20), match.index);
    const after = sql.slice(match.index + match[0].length, match.index + match[0].length + 9);
    NodeAssert.ok(
      /(?:json_extract|json_type|json_valid|json_each)\((?:[a-z]\.)?$/.test(before) ||
        after === " IS NULL\n",
      `${match[0]} at ${match.index}`,
    );
  }
  NodeAssert.ok(!sql.includes("workflow_waits"), "an ask's wait is gone by the time it completes");
  for (const match of sql.matchAll(/\bp\.value\b/g)) {
    NodeAssert.match(sql.slice(Math.max(0, match.index - 20), match.index), /json_extract\($/);
  }
  for (const word of [
    "search_text",
    "title",
    "answers",
    "feedback",
    "$.text",
    "$.answeredBy",
    "$.reason",
    "detail",
    "said",
    "SELECT *",
    ".*",
  ]) {
    NodeAssert.ok(!sql.includes(word), word);
  }
});

NodeTest.test(
  "refuses a live database and a schema it doesn't know, rather than print zeros",
  () => {
    const live = snapshot();
    try {
      NodeFS.writeFileSync(`${live.path}-wal`, "");
      const result = metrics(live.path);
      NodeAssert.equal(result.status, 1);
      NodeAssert.match(result.stderr, /-wal beside it/);
      NodeAssert.equal(result.stdout, "");
    } finally {
      live.done();
    }
    const dropped = snapshot({
      drop: "ALTER TABLE orchestration_v2_projection_runtime_requests DROP COLUMN resolved_at",
    });
    try {
      const result = metrics(dropped.path);
      NodeAssert.equal(result.status, 1);
      NodeAssert.match(
        result.stderr,
        /orchestration_v2_projection_runtime_requests has no resolved_at/,
      );
      NodeAssert.equal(result.stdout, "");
    } finally {
      dropped.done();
    }
    const unnamed = snapshot({ noCreatedBy: true });
    try {
      const result = metrics(unnamed.path);
      NodeAssert.equal(result.status, 1);
      NodeAssert.match(result.stderr, /no message says who created it/);
      NodeAssert.equal(result.stdout, "");
    } finally {
      unnamed.done();
    }
  },
);

// Every question fork/workflows asks, where it asks it, and the step names it asks under at run time. An ended run's
// wait is gone, so metrics.py tells an ask's kind from its step's name alone: a new ask, or a new name for one, must
// come here and to its table, or it would count as "other" without anyone noticing.
const ASKS: ReadonlyArray<{
  readonly file: string;
  readonly kind: string;
  readonly names: ReadonlyArray<string>;
}> = [
  { file: "bot.ts", kind: "spend", names: ["spend"] },
  { file: "bot.ts", kind: "question", names: ["ask/1", "ask/12"] },
  { file: "lib/breaker.mjs", kind: "stall", names: [] },
  { file: "lib/deliver.mjs", kind: "merge", names: ["ready"] },
  { file: "lib/gate.mjs", kind: "checks", names: ["after/1", "gate/2/after/3", "check/after/1"] },
  {
    file: "lib/spend.mjs",
    kind: "spend",
    names: ["t1/spend/ask", "split/spend/ask", "split/2/ask"],
  },
  { file: "lib/spend.mjs", kind: "spend", names: ["parts/ceiling/1/ask", "parts/budget/3/ask"] },
  { file: "pr-loop.ts", kind: "stall", names: ["t4/stall/ask"] },
  { file: "spec.ts", kind: "plan", names: ["approve/1", "approve/12"] },
  { file: "team.ts", kind: "stall", names: ["t4/stall/ask", "parts/stall/2/ask"] },
  { file: "team.ts", kind: "checks", names: ["checks/after/2"] },
  {
    file: "team.ts",
    kind: "conflict",
    names: ["merge/p1/conflict/2", "merge/p2/3/again/1/conflict/1"],
  },
  { file: "triage.ts", kind: "fix", names: ["fix-it"] },
];

NodeTest.test(
  "tells every ask fork/workflows makes by its declared kind, from its step's name",
  () => {
    const root = NodePath.join(import.meta.dirname, "..", "workflows");
    const found: Array<string> = [];
    const walk = (dir: string) => {
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
        const path = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.(?:ts|mjs)$/.test(entry.name) && !/\.test\.|\.d\.m?ts$/.test(entry.name)) {
          const source = NodeFS.readFileSync(path, "utf8");
          for (const call of source.matchAll(/(?<!function )\b(T3\.ask|ask|askStall)\(/g)) {
            const kind =
              call[1] === "askStall"
                ? "stall"
                : (/\bkind: "([^"]+)"/.exec(source.slice(call.index, call.index + 400))?.[1] ??
                  "none");
            found.push(`${NodePath.relative(root, path)} ${kind}`);
          }
        }
      }
    };
    walk(root);
    NodeAssert.deepEqual(found.sort(), ASKS.map((ask) => `${ask.file} ${ask.kind}`).sort());
    const names = ASKS.flatMap((ask) => ask.names.map((name) => ({ name, kind: ask.kind })));
    const told = NodeChildProcess.spawnSync(
      "python3",
      [
        "-I",
        "-c",
        "import json, runpy, sys\n" +
          "kind = runpy.run_path(sys.argv[1])['ask_kind']\n" +
          "print(json.dumps([kind(name) for name in json.load(sys.stdin)]))",
        SCRIPT,
      ],
      { input: JSON.stringify(names.map((each) => each.name)), encoding: "utf8" },
    );
    NodeAssert.equal(told.stderr, "");
    NodeAssert.deepEqual(
      JSON.parse(told.stdout).map((kind: string, at: number) => `${names[at]!.name} ${kind}`),
      names.map((each) => `${each.name} ${each.kind}`),
    );
  },
);
