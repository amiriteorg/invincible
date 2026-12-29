// A bot's label (fork/workflows/BOTS.md, "A label that starts it"): once a minute, each open issue and pull request that
// newly carries a bot's label starts one task of that bot, one at a time. What already carries the label when it is set
// starts nothing. A stranger can write an issue but not label one, so the label is the owner's word to take it; a label
// an issue's own author put on (an issue template can) isn't.
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { IssueDetail, IssueListEntry } from "@t3tools/contracts/issue";
import type { PullRequestListEntry } from "@t3tools/contracts/pullRequest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readBot } from "../../../../fork/workflows/lib/bot.mjs";
import * as IssueService from "../issue/IssueService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { issueReference } from "../workflows/runReferences.ts";
import { pullRequestReferenceOf } from "../workflows/WorkflowForge.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { prefixUpperBound, type ReferenceInput } from "../workflows/WorkflowStore.ts";

const LOOK_EVERY = Duration.minutes(1);
const PAGE = 100;
/** Past this many pages, what carries the label when it is set can't be told from what is given it after. */
const PAGES_AT_MOST = 10;
/** Items read in one look: a label an issue template puts on everything costs no more than this a minute. */
const READS_AT_MOST = 5;
const BODY_CHARS = 16_000;

export const botLabelKey = (name: string) => `bots/${name}/label`;
const BOT_KEY = /^bots\/([^/]+)$/u;
const BOTS_PREFIX = "bots/";
const BOTS_END = prefixUpperBound(BOTS_PREFIX);

const StoredLabel = Schema.Struct({
  label: Schema.String,
  /** Addresses that start nothing more: those that carried the label when it was set, and those taken since. Null until that listing was first read whole. */
  issues: Schema.NullOr(Schema.Array(Schema.String)),
  pullRequests: Schema.NullOr(Schema.Array(Schema.String)),
  /** Issues passed over for who labelled them, by when they were last updated: labelled again, one is read again. */
  passed: Schema.Record(Schema.String, Schema.String),
  /** The task it took last: the next waits until it ends. */
  run: Schema.NullOr(Schema.String),
  /** Why it isn't looking, or passes an item over, for the Bots panel to say. */
  problem: Schema.NullOr(Schema.String),
});
type StoredLabel = typeof StoredLabel.Type;
const StoredLabelJson = Schema.fromJsonString(StoredLabel);
const encodeStored = Schema.encodeSync(StoredLabelJson);
const decodeEntry = Schema.decodeUnknownOption(StoredLabel);
const decodeStored = Schema.decodeUnknownOption(StoredLabelJson);
const decodeAny = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** Why the bot's label isn't starting it, from its stored entry; null for none, or an entry of an earlier label. */
export function labelProblemOf(entry: unknown, label: string | undefined): string | null {
  const stored = Option.getOrNull(decodeEntry(entry));
  return stored !== null && stored.label === label ? stored.problem : null;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const withoutStop = (message: string) => message.trim().replace(/\.+$/u, "");

/**
 * Whether the issue's own author put the label on, someone else than the account this server is signed in as. A tracker
 * that names neither the account nor who labelled it says nothing, and the label counts.
 */
function labelledByStranger(
  detail: Pick<IssueDetail, "author" | "events" | "viewer">,
  label: string,
): boolean {
  if (detail.author === null || detail.viewer === null) return false;
  const put = detail.events
    .filter((event) => event.kind === "labeled" && same(event.detail ?? "", label))
    .toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .at(-1);
  return (
    put?.actor != null &&
    same(put.actor.login, detail.author.login) &&
    !same(detail.author.login, detail.viewer)
  );
}

type Entry =
  | { readonly kind: "issues"; readonly row: IssueListEntry }
  | { readonly kind: "pullRequests"; readonly row: PullRequestListEntry };

interface Listed<Row> {
  readonly rows: ReadonlyArray<Row>;
  /** Whether the project has anything of the kind this server reads. */
  readonly read: boolean;
  readonly failed: string | null;
  readonly more: boolean;
}

interface Bot {
  readonly name: string;
  readonly project: string;
  readonly label: string;
  /** Its record as stored: a look that ends after the bot changed writes nothing. */
  readonly json: string;
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const issues = yield* IssueService.IssueService;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const projects = yield* ProjectService.ProjectService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const workflows = yield* Workflows.Workflows;

  const read = Effect.fnUntraced(function* (key: string) {
    const rows = yield* sql<{ readonly value_json: string }>`
      SELECT value_json FROM workflow_store WHERE key = ${key}
    `;
    return rows[0]?.value_json;
  });

  const labelledBots = Effect.fnUntraced(function* () {
    const rows = yield* sql<{ readonly key: string; readonly value_json: string }>`
      SELECT key, value_json FROM workflow_store
      WHERE ${sql.and([
        sql`key >= ${BOTS_PREFIX}`,
        ...(BOTS_END === null ? [] : [sql`key < ${BOTS_END}`]),
        sql`key NOT LIKE 'bots/%/%'`,
      ])}
      ORDER BY key
    `;
    return rows.flatMap((row): ReadonlyArray<Bot> => {
      const name = BOT_KEY.exec(row.key)?.[1];
      const raw = Option.getOrNull(decodeAny(row.value_json));
      const bot = name === undefined ? null : readBot(name, raw).bot;
      return bot === null || bot.label === undefined
        ? []
        : [{ name: bot.name, project: bot.project, label: bot.label, json: row.value_json }];
    });
  });

  const save = (bot: Bot, stored: StoredLabel) =>
    sql.withTransaction(
      Effect.gen(function* () {
        // A bot deleted or changed during the look isn't the one it was for.
        if ((yield* read(`bots/${bot.name}`)) !== bot.json) return;
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO workflow_store (key, value_json, updated_at)
          VALUES (${botLabelKey(bot.name)}, ${encodeStored(stored)}, ${at})
          ON CONFLICT (key) DO UPDATE
          SET value_json = excluded.value_json, updated_at = excluded.updated_at
        `;
      }),
    );

  /**
   * The open items `page` lists: every page when `whole`, else the first, where a listing by last update has what was
   * just labelled.
   */
  const listed = Effect.fnUntraced(function* <Row, E>(
    whole: boolean,
    page: (cursors: Record<string, string> | undefined) => Effect.Effect<
      {
        readonly rows: ReadonlyArray<Row>;
        readonly read: boolean;
        readonly errors: ReadonlyArray<{ readonly message: string }>;
        readonly nextCursors: Readonly<Record<string, string>>;
      },
      E
    >,
  ): Effect.fn.Return<Listed<Row>, E> {
    const rows: Array<Row> = [];
    let cursors: Record<string, string> | undefined;
    for (let count = 0; count < PAGES_AT_MOST; count += 1) {
      const result = yield* page(cursors);
      rows.push(...result.rows);
      const failed = result.errors[0]?.message ?? null;
      if (!whole || failed !== null || Object.keys(result.nextCursors).length === 0) {
        return { rows, read: result.read, failed, more: false };
      }
      cursors = { ...result.nextCursors };
    }
    return { rows, read: true, failed: null, more: true };
  });

  const labelledIssues = (projectId: ProjectId, label: string, whole: boolean) =>
    listed(whole, (cursors) =>
      Effect.map(
        issues.list({
          projectId,
          state: "open",
          labels: [label],
          limit: PAGE,
          ...(cursors === undefined ? {} : { cursors }),
        }),
        ({ entries, trackers, errors, nextCursors }) => ({
          rows: entries,
          read: trackers.length > 0,
          errors,
          nextCursors,
        }),
      ),
    );

  // Not every host filters pull requests by label, so theirs are read and compared here.
  const labelledPullRequests = (projectId: ProjectId, label: string, whole: boolean) =>
    listed(whole, (cursors) =>
      Effect.map(
        pullRequests.list({
          projectId,
          state: "open",
          limit: PAGE,
          ...(cursors === undefined ? {} : { cursors }),
        }),
        ({ entries, providers, errors, nextCursors }) => ({
          rows: entries.filter((row) => row.labels.some((carried) => same(carried.name, label))),
          read: providers.length > 0,
          errors,
          nextCursors,
        }),
      ),
    );

  const busy = (run: string | null) =>
    run === null
      ? Effect.succeed(false)
      : workflows.get(run).pipe(
          Effect.map(({ run }) => run.endedAt === null),
          // Deleted since: nothing to wait for.
          Effect.orElseSucceed(() => false),
        );

  const readIssue = Effect.fnUntraced(function* (row: IssueListEntry, label: string) {
    const { projectId, tracker, host, scope, key } = row;
    const detail = yield* issues.detail({ projectId, tracker, host, scope, key });
    if (detail.closedAt !== null || !detail.labels.some(({ name }) => same(name, label))) {
      return null;
    }
    if (labelledByStranger(detail, label)) return "stranger" as const;
    return {
      item: {
        kind: "issue",
        name: detail.displayKey.startsWith("#")
          ? `${detail.scope}${detail.displayKey}`
          : detail.displayKey,
        url: detail.url,
        title: detail.title,
        author: detail.author?.login ?? null,
        body: detail.body,
      },
      subject: issueReference({ projectId, tracker, host, scope, key }, detail),
    };
  });

  const readPullRequest = Effect.fnUntraced(function* (row: PullRequestListEntry, label: string) {
    const { projectId, host, repository, number } = row;
    const detail = yield* pullRequests.detail({ projectId, host, repository, number });
    if (detail.state !== "open" || !detail.labels.some(({ name }) => same(name, label))) {
      return null;
    }
    return {
      item: {
        kind: "pullRequest",
        name: `${repository}#${number}`,
        url: detail.url,
        title: detail.title,
        author: detail.author?.login ?? null,
        body: detail.body,
      },
      subject: pullRequestReferenceOf({ projectId, host, repository, number }, detail),
    };
  });

  /** Start the bot on one item: its run, "stranger" when its label doesn't count, or null when it has moved on since. */
  const take = Effect.fnUntraced(function* (bot: Bot, entry: Entry) {
    const found = yield* entry.kind === "issues"
      ? readIssue(entry.row, bot.label)
      : readPullRequest(entry.row, bot.label);
    if (found === null || found === "stranger") return found;
    const { item, subject } = found;
    const body =
      item.body.length > BODY_CHARS
        ? `${item.body.slice(0, BODY_CHARS)}… (cut: the rest is at its address)`
        : item.body;
    return yield* workflows.start(
      "bot",
      {
        name: bot.name,
        project: bot.project,
        text: `${item.name}, given by the label "${bot.label}": ${item.url}`,
        item: { ...item, body, label: bot.label },
      },
      // Once an item, whatever a crash before it's noted forgets.
      {
        idempotencyKey: `label/${bot.name}/${bot.label}/${item.url}`,
        subject: subject satisfies ReferenceInput,
      },
    );
  });

  const lookFor = Effect.fnUntraced(function* (bot: Bot) {
    const project = Option.getOrNull(yield* projects.getByWorkspaceRoot(bot.project));
    if (project === null) return;
    const json = yield* read(botLabelKey(bot.name));
    const before = json === undefined ? null : Option.getOrNull(decodeStored(json));
    const stored: StoredLabel =
      before !== null && before.label === bot.label
        ? before
        : {
            label: bot.label,
            issues: null,
            pullRequests: null,
            passed: {},
            run: null,
            problem: null,
          };
    const known = { issues: stored.issues, pullRequests: stored.pullRequests };
    const problems: Array<string> = [];

    /** What of a listing is new. The first one read whole only notes what is there. */
    const newOf = <Row extends { readonly url: string }>(
      kind: Entry["kind"],
      what: string,
      listing: Result.Result<Listed<Row>, { readonly message: string }>,
    ): ReadonlyArray<Row> => {
      const failed = Result.isFailure(listing) ? listing.failure.message : listing.success.failed;
      if (failed !== null) problems.push(`Its ${what} can't be read: ${withoutStop(failed)}.`);
      if (Result.isFailure(listing)) return [];
      const seen = known[kind];
      if (seen !== null) return listing.success.rows.filter((row) => !seen.includes(row.url));
      if (listing.success.more) {
        problems.push(
          `The label starts it on no ${what}: more than ${PAGE * PAGES_AT_MOST} are open, too many to tell the new ones.`,
        );
      } else if (failed === null && listing.success.read) {
        known[kind] = listing.success.rows.map((row) => row.url);
      }
      return [];
    };
    const issueListing = yield* Effect.result(
      labelledIssues(project.id, bot.label, known.issues === null),
    );
    const pullRequestListing = yield* Effect.result(
      labelledPullRequests(project.id, bot.label, known.pullRequests === null),
    );
    if (
      Result.isSuccess(issueListing) &&
      !issueListing.success.read &&
      Result.isSuccess(pullRequestListing) &&
      !pullRequestListing.success.read
    ) {
      problems.push("The label can't start it: this server reads no issues or pull requests here.");
    }
    const passed: Record<string, string> = {};
    const fresh: ReadonlyArray<Entry> = [
      ...newOf("issues", "issues", issueListing).flatMap((row): ReadonlyArray<Entry> => {
        if (stored.passed[row.url] !== row.updatedAt) return [{ kind: "issues", row }];
        passed[row.url] = row.updatedAt;
        return [];
      }),
      ...newOf("pullRequests", "pull requests", pullRequestListing).map((row): Entry => ({
        kind: "pullRequests",
        row,
      })),
    ].toSorted((a, b) => Date.parse(a.row.createdAt) - Date.parse(b.row.createdAt));

    let run = stored.run;
    if (fresh.length > 0 && !(yield* busy(run))) {
      for (const entry of fresh.slice(0, READS_AT_MOST)) {
        const taken = yield* Effect.result(take(bot, entry));
        if (Result.isFailure(taken)) {
          problems.push(`${entry.row.url} wasn't taken: ${withoutStop(taken.failure.message)}.`);
        } else if (taken.success === "stranger") {
          passed[entry.row.url] = entry.row.updatedAt;
        } else if (taken.success !== null) {
          known[entry.kind] = [...(known[entry.kind] ?? []), entry.row.url];
          run = taken.success.runId;
          break;
        }
      }
    }
    const strangers = Object.keys(passed);
    if (strangers.length > 0) {
      problems.push(
        strangers.length === 1
          ? `${strangers[0]} wasn't taken: its author put the label on. To give it, take the label off and put it on yourself.`
          : `${strangers.length} issues weren't taken: their authors put the label on. To give one, take the label off and put it on yourself.`,
      );
    }
    const next: StoredLabel = {
      label: bot.label,
      ...known,
      passed,
      run,
      problem: problems.length === 0 ? null : problems.join(" "),
    };
    if (before === null || encodeStored(next) !== encodeStored(before)) yield* save(bot, next);
  });

  const look = Effect.gen(function* () {
    if (!(yield* settings.getSettings).workflowsEnabled) return;
    for (const bot of yield* labelledBots()) {
      yield* lookFor(bot).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("fork.bot-labels.look-failed", { bot: bot.name, cause }),
        ),
      );
    }
  }).pipe(Effect.withSpan("fork.botLabels.look"));

  return { look };
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const { look } = yield* make;
    yield* forkParked(
      look.pipe(
        Effect.catchCause((cause) => Effect.logWarning("fork.bot-labels.look-failed", { cause })),
        Effect.andThen(Effect.sleep(LOOK_EVERY)),
        Effect.forever,
      ),
    );
  }),
);
