// Fork: why lines of code exist: the commits that wrote them, from git (FORK.md). The pull requests, and the threads
// that opened them, are added by the tool (codeOriginTool.ts).
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

/** Lines of the file as it is on disk that one commit last changed, and where they were in that commit. */
export interface BlamedRange {
  /** Null for lines not committed yet. */
  readonly sha: string | null;
  /** The file's path in that commit, which a rename since then changed. */
  readonly path: string;
  readonly startLine: number;
  readonly lineCount: number;
}

export interface OriginCommit {
  readonly sha: string;
  readonly author: string;
  /** When it was committed, which for a merged pull request is when it was merged. */
  readonly committedAt: string;
  readonly subject: string;
  readonly body: string;
}

const UNCOMMITTED = /^0+$/;
const HEADER = /^([0-9a-f]{40,64}) (\d+) \d+(?: \d+)?$/;

/** `git blame --porcelain` as ranges, each unbroken in its commit, in the file's order. */
export function parseBlame(porcelain: string): ReadonlyArray<BlamedRange> {
  const paths = new Map<string, string>();
  const lines: Array<{ readonly sha: string; readonly line: number; path: string }> = [];
  for (const text of porcelain.split("\n")) {
    // A line of the file starts with a tab, so none is read as a header.
    if (text.startsWith("\t")) continue;
    const header = HEADER.exec(text);
    if (header !== null) {
      lines.push({ sha: header[1]!, line: Number(header[2]), path: paths.get(header[1]!) ?? "" });
    } else if (text.startsWith("filename ")) {
      // Said once a commit and path, right after the first header it is for.
      const last = lines.at(-1);
      if (last === undefined) continue;
      last.path = text.slice("filename ".length);
      paths.set(last.sha, last.path);
    }
  }
  const ranges: Array<{ sha: string | null; path: string; startLine: number; lineCount: number }> =
    [];
  for (const { sha, line, path } of lines) {
    const owner = UNCOMMITTED.test(sha) ? null : sha;
    const last = ranges.at(-1);
    if (
      last !== undefined &&
      last.sha === owner &&
      last.path === path &&
      last.startLine + last.lineCount === line
    ) {
      last.lineCount += 1;
    } else {
      ranges.push({ sha: owner, path, startLine: line, lineCount: 1 });
    }
  }
  return ranges;
}

// Each field ends in a NUL and each commit in a record separator: neither can be in a message.
const FORMAT = "%H%x00%an%x00%cI%x00%s%x00%b%x00%x1e";

export function parseCommits(output: string): ReadonlyArray<OriginCommit> {
  return output.split("\x1e").flatMap((record) => {
    const fields = record.trimStart().split("\0");
    // A record the output limit cut has fewer fields.
    if (fields.length !== 6) return [];
    const [sha, author, committedAt, subject, body] = fields as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    return [{ sha, author, committedAt, subject, body: withoutTrailers(body) }];
  });
}

/** A message without its closing `Co-authored-by:` and `Signed-off-by:` lines, which say nothing of why. */
export function withoutTrailers(body: string): string {
  return body
    .split("\n")
    .filter((line) => !/^(?:co-authored-by|signed-off-by|reviewed-by|change-id):/i.test(line))
    .join("\n")
    .trim();
}

/** The pull request a commit's subject names, as each host's merges and squashes write it. */
export function pullRequestNumberOf(subject: string): number | null {
  const found =
    /^Merge pull request #(\d+) /.exec(subject) ??
    /^Merged PR (\d+):/.exec(subject) ??
    /\((?:#|!|pull request #)(\d+)\)\s*$/.exec(subject);
  return found === null ? null : Number(found[1]);
}

export class CodeOriginError extends Schema.TaggedError<CodeOriginError>()("CodeOriginError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

// The lines' own commits are all read; what changed the lines before them is sought for the largest ranges only.
const TRACED_RANGES = 3;
const TRACED_COMMITS = 40;
const TIMEOUT_MS = 20_000;
const OUTPUT_BYTES = 2_000_000;
const MERGES_TRIED = 5;

export interface CodeOriginRequest {
  /** The file's own folder, so a repository inside the project's is the one read. */
  readonly folder: string;
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface CodeOrigin {
  /** The repository's top folder. */
  readonly root: string;
  /** Newest first. `lines` is how many of the lines asked about a commit last changed: 0 for an earlier one. */
  readonly commits: ReadonlyArray<OriginCommit & { readonly lines: number }>;
  readonly uncommittedLines: number;
  /** False where git didn't follow every line back to where it began. */
  readonly complete: boolean;
}

const runGit = Effect.fn("codeOrigin.git")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  allowNonZeroExit = false,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const result = yield* git
    .execute({
      operation: "codeOrigin",
      cwd,
      args: ["-c", "core.quotePath=false", ...args],
      timeoutMs: TIMEOUT_MS,
      maxOutputBytes: OUTPUT_BYTES,
      allowNonZeroExit: true,
      env: { GIT_OPTIONAL_LOCKS: "0" },
    })
    .pipe(Effect.mapError((cause) => new CodeOriginError({ message: cause.message, cause })));
  // Git's own words tell the agent what to ask instead: "file a.ts has only 12 lines".
  if (result.exitCode !== 0 && !allowNonZeroExit)
    return yield* new CodeOriginError({
      message: result.stderr.trim().replace(/^fatal: /, "") || "Git could not read the history.",
    });
  return result;
});

/** The commits that last changed the lines, and those that changed them before. */
export const codeOrigin = Effect.fn("codeOrigin")(function* (request: CodeOriginRequest) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = (yield* runGit(request.folder, ["rev-parse", "--show-toplevel"])).stdout.trim();
  const ignoreFile = path.join(root, ".git-blame-ignore-revs");
  const ignores = yield* fileSystem.exists(ignoreFile).pipe(Effect.orElseSucceed(() => false));
  const blame = yield* runGit(request.folder, [
    "blame",
    "--porcelain",
    "--no-textconv",
    "-w",
    "-M",
    "-C",
    ...(ignores ? ["--ignore-revs-file", ignoreFile] : []),
    `-L${request.startLine},${request.endLine}`,
    "--",
    request.file,
  ]);
  const blamed = parseBlame(blame.stdout);
  const committed = blamed.flatMap((range) =>
    range.sha === null ? [] : [{ ...range, sha: range.sha }],
  );

  const lines = new Map<string, number>();
  for (const { sha, lineCount } of committed) lines.set(sha, (lines.get(sha) ?? 0) + lineCount);
  const commits = new Map<string, OriginCommit>();
  const keep = (output: string) => {
    const read = parseCommits(output);
    for (const commit of read) commits.set(commit.sha, commit);
    return read.length;
  };
  if (lines.size > 0) {
    keep(
      (yield* runGit(root, ["log", "--no-walk", `--format=${FORMAT}`, ...lines.keys(), "--"]))
        .stdout,
    );
  }

  const followed = yield* Effect.forEach(
    committed.toSorted((left, right) => right.lineCount - left.lineCount).slice(0, TRACED_RANGES),
    // From where the range was in its own commit, so later edits above it don't shift its lines.
    (range) =>
      runGit(root, [
        "log",
        "--no-patch",
        "--no-textconv",
        `--max-count=${TRACED_COMMITS}`,
        `--format=${FORMAT}`,
        `-L${range.startLine},${range.startLine + range.lineCount - 1}:${range.path}`,
        range.sha,
      ]).pipe(
        Effect.map(({ stdout }) => keep(stdout) < TRACED_COMMITS),
        // The commits that last changed the lines answer most of the question without it.
        Effect.orElseSucceed(() => false),
      ),
    { concurrency: 2 },
  );

  return {
    root,
    commits: [...commits.values()]
      .map((commit) => ({ ...commit, lines: lines.get(commit.sha) ?? 0 }))
      .toSorted((left, right) => Date.parse(right.committedAt) - Date.parse(left.committedAt)),
    uncommittedLines: blamed
      .filter((range) => range.sha === null)
      .reduce((total, range) => total + range.lineCount, 0),
    complete: followed.every(Boolean) && committed.length <= TRACED_RANGES,
  } satisfies CodeOrigin;
});

/** The pull request merge that brought a commit in, where a repository keeps its branches' own commits. */
export const mergeOf = Effect.fn("codeOrigin.mergeOf")(
  function* (root: string, sha: string) {
    const { stdout } = yield* runGit(root, [
      "log",
      "--merges",
      "--ancestry-path",
      "--reverse",
      "--extended-regexp",
      "--grep=^Merge pull request #[0-9]+ |^Merged PR [0-9]+:",
      `--format=${FORMAT}`,
      `${sha}..HEAD`,
      "--",
    ]);
    for (const merge of parseCommits(stdout).slice(0, MERGES_TRIED)) {
      // A branch started after the commit also has it: only a merge whose own line lacked it brought it in.
      const had = yield* runGit(root, ["merge-base", "--is-ancestor", sha, `${merge.sha}^1`], true);
      if (had.exitCode === 1) return merge;
    }
    return null;
  },
  Effect.orElseSucceed(() => null),
);
