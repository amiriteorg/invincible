/* oxlint-disable effecttsgo/node-builtin-import -- builds real git repositories on disk */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { codeOrigin, mergeOf, pullRequestNumberOf } from "./codeOrigin.ts";
import { commitsToShow, isPullRequestOf } from "./codeOriginTool.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-code-origin-" })),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);

/** A repository whose commits are a minute apart, so "newest first" has one answer. */
const repository = Effect.acquireRelease(
  Effect.sync(() => {
    const root = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "code-origin-")),
    );
    let minute = 0;
    const git = (...args: ReadonlyArray<string>) => {
      const date = `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`;
      return NodeChildProcess.execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_SYSTEM: "/dev/null",
          GIT_AUTHOR_NAME: "Ada",
          GIT_AUTHOR_EMAIL: "ada@example.com",
          GIT_COMMITTER_NAME: "Ada",
          GIT_COMMITTER_EMAIL: "ada@example.com",
          GIT_AUTHOR_DATE: date,
          GIT_COMMITTER_DATE: date,
        },
      }).trim();
    };
    const write = (file: string, lines: ReadonlyArray<string>) => {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, file), `${lines.join("\n")}\n`);
    };
    const commit = (message: string) => {
      minute += 1;
      git("add", "-A");
      git("commit", "-qm", message);
      return git("rev-parse", "HEAD");
    };
    git("init", "-q", "-b", "main");
    return { root, git, write, commit, tick: () => void (minute += 1) };
  }),
  ({ root }) => Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
);

it.layer(layer)("codeOrigin", (it) => {
  it.effect("follows lines through a reindent, a rename and an edit to where they began", () =>
    Effect.gen(function* () {
      const { root, write, commit, git } = yield* repository;
      write("old/ñame.ts", ["export function wait() {", "return 5000;", "}", "const other = 1;"]);
      const first = commit("feat: wait (#1)\n\nThe API needs it.\n\nCo-authored-by: Bob <b@x.y>");
      write("old/ñame.ts", ["export function wait() {", "return 9000;", "}", "const other = 1;"]);
      const edit = commit("fix: wait longer (#2)");
      NodeFS.mkdirSync(NodePath.join(root, "new"));
      git("mv", "old/ñame.ts", "new/name.ts");
      commit("refactor: move (#3)");
      write("new/name.ts", [
        "// top",
        "export function wait() {",
        "  return 9000;",
        "}",
        "const other = 1;",
      ]);
      commit("style: indent (#4)");
      write("new/name.ts", [
        "// top",
        "export function wait() {",
        "  return 9000;",
        "}",
        "const other = 1;",
        "const draft = 2;",
      ]);

      const origin = yield* codeOrigin({
        folder: NodePath.join(root, "new"),
        file: "name.ts",
        startLine: 3,
        endLine: 3,
      });
      assert.deepEqual(
        origin.commits.map(({ sha, lines, body }) => ({ sha, lines, body })),
        [
          { sha: edit, lines: 1, body: "" },
          { sha: first, lines: 0, body: "The API needs it." },
        ],
      );
      assert.isTrue(origin.complete);

      const draft = yield* codeOrigin({
        folder: NodePath.join(root, "new"),
        file: "name.ts",
        startLine: 5,
        endLine: 6,
      });
      assert.equal(draft.uncommittedLines, 1);
      assert.deepEqual(
        draft.commits.map(({ sha, lines }) => [sha, lines]),
        [[first, 1]],
      );

      const past = yield* codeOrigin({
        folder: NodePath.join(root, "new"),
        file: "name.ts",
        startLine: 90,
        endLine: 90,
      }).pipe(Effect.flip);
      assert.equal(past.message, "file new/name.ts has only 6 lines");
    }),
  );

  it.effect(
    "names the merge that brought a branch's commit in, and none for one made on main",
    () =>
      Effect.gen(function* () {
        const { root, git, write, commit, tick } = yield* repository;
        write("a.ts", ["one"]);
        const direct = commit("one");
        git("checkout", "-qb", "topic");
        write("b.ts", ["two"]);
        const onBranch = commit("two");
        git("checkout", "-q", "main");
        tick();
        git("merge", "-q", "--no-ff", "-m", "Merge pull request #7 from acme/topic", "topic");
        const merge = git("rev-parse", "HEAD");

        assert.equal((yield* mergeOf(root, onBranch))?.sha, merge);
        assert.isNull(yield* mergeOf(root, direct));
      }),
  );
});

it("reads a pull request's number from each host's subject, and not from an issue named in passing", () => {
  assert.deepEqual(
    [
      "fix: retry (#12)",
      "Merge pull request #7 from acme/topic",
      "Merged PR 31: Retry",
      "Retry (!9)",
      "Retry (pull request #4)",
      "fix #12: retry",
      "retry",
    ].map(pullRequestNumberOf),
    [12, 7, 31, 9, 4, null, null],
  );
});

it("refuses a fork's own pull request that only shares the number of its parent's", () => {
  const commit = {
    sha: "a".repeat(40),
    committedAt: "2026-01-01T00:00:00Z",
    subject: "fix: retry (#12)",
  };
  const other = {
    title: "docs: typo",
    mergedAt: "2026-01-01T00:01:00Z",
    mergeCommitSha: "b".repeat(40),
  };
  assert.isFalse(isPullRequestOf(other, commit));
  assert.isTrue(isPullRequestOf({ ...other, mergeCommitSha: commit.sha }, commit));
  // Cherry-picked or rebased, so the commit is not the one the host merged.
  assert.isTrue(isPullRequestOf({ ...other, title: "fix: retry" }, commit));
});

it("shows the commits with the most lines, and always the first one", () => {
  const commits = [
    ...Array.from({ length: 10 }, (_, index) => ({ id: `now${index}`, lines: 10 - index })),
    { id: "later", lines: 0 },
    { id: "middle", lines: 0 },
    { id: "first", lines: 0 },
  ];
  assert.deepEqual(
    commitsToShow(commits).map(({ id }) => id),
    ["now0", "now1", "now2", "now3", "now4", "now5", "later", "first"],
  );
});
