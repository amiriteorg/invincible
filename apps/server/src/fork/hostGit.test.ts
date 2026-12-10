// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import { routedRun } from "./hostGit.ts";

const ME = process.getuid?.() ?? 0;

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trim();

/** A zone's projects folder with one routed project, a repository, and a stand-in for root's route file. */
function world(gitAllow?: { worktreeConfig?: boolean; submodules?: ReadonlyArray<string> }) {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "host-git-")));
  const projects = NodePath.join(root, "projects");
  const project = NodePath.join(projects, "web");
  const other = NodePath.join(projects, "other");
  NodeFS.mkdirSync(NodePath.join(projects, ".worktrees", "web"), { recursive: true });
  for (const one of [project, other]) {
    NodeFS.mkdirSync(one, { recursive: true });
    git(one, "init", "-q", "-b", "main");
    NodeFS.writeFileSync(NodePath.join(one, "file.txt"), "base\n");
    git(one, "add", "file.txt");
    git(one, "commit", "-q", "-m", "base");
  }
  const client = NodePath.join(root, "client.py");
  NodeFS.writeFileSync(client, "# the broker's client\n", { mode: 0o644 });
  const routeFile = NodePath.join(root, "vm-route.json");
  NodeFS.writeFileSync(
    routeFile,
    JSON.stringify({
      client,
      socket: NodePath.join(root, "vm.sock"),
      routes: [{ project, argv: ["invincible-agent", "acp"], ...(gitAllow ? { gitAllow } : {}) }],
    }),
    { mode: 0o644 },
  );
  /** A command the repository's config or attributes could name: it leaves `name` behind if it ever runs. */
  const trap = (name: string) => {
    const marker = NodePath.join(root, `${name}-ran`);
    const script = NodePath.join(root, `${name}.sh`);
    NodeFS.writeFileSync(script, `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 1\n`, {
      mode: 0o755,
    });
    return { script, ran: () => NodeFS.existsSync(marker) };
  };
  return { root, projects, project, other, routeFile, trap };
}

const vcsLayer = VcsProcess.layer.pipe(Layer.provide(NodeServices.layer));

/** T3's own git (VcsProcess) as it would run in `world`: routed by its route file, or as it is. */
const hostGit = (routeFile: string | null) =>
  Effect.gen(function* () {
    const vcs = yield* Effect.service(VcsProcess.VcsProcess);
    const platform = yield* HostProcess.Platform;
    return {
      run: (
        cwd: string,
        args: ReadonlyArray<string>,
        extra: Partial<VcsProcess.VcsProcessInput> = {},
      ) =>
        routedRun(vcs.run, {
          routeFile,
          owner: ME,
          platform,
          configEnv: VcsProcess.gitConfigEnv,
          version: Effect.map(
            vcs.run({ operation: "HostGit.version", command: "git", args: ["--version"], cwd }),
            (output) => output.stdout,
          ),
        })({
          operation: "HostGit.test",
          command: "git",
          args,
          cwd,
          allowNonZeroExit: true,
          ...extra,
        }),
    };
  }).pipe(Effect.provide(vcsLayer));

const refusal = (exit: { readonly _tag: string }, why: RegExp) => {
  assert.equal(exit._tag, "Failure", "not refused");
  const text = JSON.stringify(exit);
  assert.match(text, /"exitCode":78/);
  assert.match(text, /invz-vm: /);
  assert.match(text, why);
};

describe("host git in a routed project runs nothing the VM could have written", () => {
  it.effect(
    "no hook, no fsmonitor, no external diff, no ssh command, credential helper or gpg",
    () =>
      Effect.gen(function* () {
        const w = world();
        const routed = yield* hostGit(w.routeFile);
        const hook = w.trap("pre-commit");
        NodeFS.copyFileSync(hook.script, NodePath.join(w.project, ".git", "hooks", "pre-commit"));
        NodeFS.chmodSync(NodePath.join(w.project, ".git", "hooks", "pre-commit"), 0o755);
        const fsmonitor = w.trap("fsmonitor");
        const diff = w.trap("diff-external");
        const ssh = w.trap("ssh-command");
        const credential = w.trap("credential-helper");
        const gpg = w.trap("gpg-program");
        git(w.project, "config", "core.fsmonitor", fsmonitor.script);
        git(w.project, "config", "diff.external", diff.script);
        git(w.project, "config", "core.sshCommand", ssh.script);
        git(w.project, "config", "credential.helper", `!${credential.script}`);
        git(w.project, "config", "gpg.program", gpg.script);
        NodeFS.writeFileSync(NodePath.join(w.project, "file.txt"), "changed\n");

        yield* routed.run(w.project, ["status", "--porcelain"]);
        yield* routed.run(w.project, ["diff"]);
        yield* routed.run(w.project, ["ls-remote", "ssh://host.invalid/x.git"], {
          env: { GIT_SSH: "/usr/bin/false" },
        });
        yield* routed.run(w.project, ["credential", "fill"], {
          stdin: "protocol=https\nhost=host.invalid\n\n",
          env: { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "" },
        });
        // Past the hook, which a trap here fails, so signing is reached.
        yield* routed.run(w.project, ["commit", "-S", "--no-verify", "-q", "-am", "signed?"]);
        yield* routed.run(w.project, ["commit", "--no-gpg-sign", "-q", "-am", "plain"]);

        assert.deepStrictEqual(
          {
            fsmonitor: fsmonitor.ran(),
            "diff.external": diff.ran(),
            "core.sshCommand": ssh.ran(),
            "credential.helper": credential.ran(),
            "gpg.program": gpg.ran(),
            "pre-commit hook": hook.ran(),
          },
          {
            fsmonitor: false,
            "diff.external": false,
            "core.sshCommand": false,
            "credential.helper": false,
            "gpg.program": false,
            "pre-commit hook": false,
          },
        );
      }),
  );

  it.effect("no merge driver, filter or textconv a worktree's attributes name", () =>
    Effect.gen(function* () {
      const w = world();
      const routed = yield* hostGit(w.routeFile);
      const merge = w.trap("merge-driver");
      const clean = w.trap("clean-filter");
      const textconv = w.trap("textconv");
      git(w.project, "checkout", "-q", "-b", "side");
      NodeFS.writeFileSync(NodePath.join(w.project, "file.txt"), "side\n");
      git(w.project, "commit", "-q", "-am", "side");
      git(w.project, "checkout", "-q", "main");
      NodeFS.writeFileSync(NodePath.join(w.project, "file.txt"), "main\n");
      git(w.project, "commit", "-q", "-am", "main");
      NodeFS.writeFileSync(
        NodePath.join(w.project, ".gitattributes"),
        "* merge=evil filter=evil diff=evil\n",
      );
      git(w.project, "config", "merge.evil.driver", merge.script);
      git(w.project, "config", "filter.evil.clean", clean.script);
      git(w.project, "config", "diff.evil.textconv", textconv.script);

      NodeFS.writeFileSync(NodePath.join(w.project, "file.txt"), "main, changed\n");
      yield* routed.run(w.project, ["status", "--porcelain"]);
      yield* routed.run(w.project, ["diff"]);
      git(w.project, "checkout", "-q", "--", "file.txt");
      yield* routed.run(w.project, ["merge", "-q", "--no-edit", "side"]);

      assert.deepStrictEqual(
        { "merge driver": merge.ran(), "clean filter": clean.ran(), textconv: textconv.ran() },
        { "merge driver": false, "clean filter": false, textconv: false },
      );
    }),
  );
});

describe("host git in a routed project finds its repository by what it checked", () => {
  it.effect("a worktree whose commondir or .git file names another repository is refused", () =>
    Effect.gen(function* () {
      const w = world();
      const routed = yield* hostGit(w.routeFile);
      const worktree = NodePath.join(w.projects, ".worktrees", "web", "one");
      git(w.project, "worktree", "add", "-q", "-b", "one", worktree);
      // Another repository, a copy of the project's own with a config of the VM's: what a redirect would bring in.
      const elsewhere = NodePath.join(w.root, "elsewhere.git");
      NodeFS.cpSync(NodePath.join(w.project, ".git"), elsewhere, { recursive: true });
      const fsmonitor = w.trap("fsmonitor");
      git(w.root, "--git-dir", elsewhere, "config", "core.fsmonitor", fsmonitor.script);

      const admin = NodePath.join(w.project, ".git", "worktrees", "one");
      NodeFS.writeFileSync(NodePath.join(admin, "commondir"), `${elsewhere}\n`);
      refusal(
        yield* Effect.exit(routed.run(worktree, ["status", "--porcelain"])),
        /commondir names .*elsewhere\.git, not .*web\/\.git/,
      );
      NodeFS.writeFileSync(NodePath.join(admin, "commondir"), "../..\n");
      assert.equal(
        (yield* routed.run(worktree, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim(),
        "one",
      );

      NodeFS.writeFileSync(
        NodePath.join(worktree, ".git"),
        `gitdir: ${NodePath.join(elsewhere, "worktrees", "one")}\n`,
      );
      refusal(
        yield* Effect.exit(routed.run(worktree, ["status", "--porcelain"])),
        /\.git names .*elsewhere\.git\/worktrees\/one, not one of .*web's worktrees/,
      );
      assert.isFalse(fsmonitor.ran(), "the other repository's fsmonitor");
    }),
  );

  it.effect(
    "no link in or under the project's .git takes host git elsewhere: a worktree's .git file is read as text",
    () =>
      Effect.gen(function* () {
        const w = world();
        const routed = yield* hostGit(w.routeFile);
        // A thread's worktree under the server's home, outside the project's folders.
        const feature = NodePath.join(w.root, "home", "worktrees", "web", "feature");
        NodeFS.mkdirSync(NodePath.dirname(feature), { recursive: true });
        git(w.project, "worktree", "add", "-q", "-b", "feature", feature);
        // The VM swaps the worktree's admin folder for a link into a repository of its own, with an fsmonitor.
        const elsewhere = NodePath.join(w.root, "elsewhere.git");
        NodeFS.cpSync(NodePath.join(w.project, ".git"), elsewhere, { recursive: true });
        const fsmonitor = w.trap("fsmonitor");
        git(w.root, "--git-dir", elsewhere, "config", "core.fsmonitor", fsmonitor.script);
        const admin = NodePath.join(w.project, ".git", "worktrees", "feature");
        NodeFS.renameSync(admin, `${admin}.real`);
        NodeFS.symlinkSync(NodePath.join(elsewhere, "worktrees", "feature"), admin);
        refusal(
          yield* Effect.exit(routed.run(feature, ["status", "--porcelain"])),
          /worktrees\/feature is a symlink/,
        );
        assert.isFalse(fsmonitor.ran(), "the other repository's fsmonitor");
        NodeFS.unlinkSync(admin);
        NodeFS.renameSync(`${admin}.real`, admin);
        // A commondir naming the project's .git only through a link is refused too: it's read as text.
        NodeFS.symlinkSync(NodePath.join(w.project, ".git"), NodePath.join(w.root, "alias"));
        NodeFS.writeFileSync(
          NodePath.join(admin, "commondir"),
          `${NodePath.join(w.root, "alias")}\n`,
        );
        refusal(
          yield* Effect.exit(routed.run(feature, ["status", "--porcelain"])),
          /commondir names .*alias, not .*web\/\.git/,
        );
        NodeFS.writeFileSync(NodePath.join(admin, "commondir"), "../..\n");
        assert.equal((yield* routed.run(feature, ["status", "--porcelain"])).exitCode, 0);
      }),
  );

  it.effect("a worktree's own config is refused unless the route allows it", () =>
    Effect.gen(function* () {
      const w = world();
      const worktree = NodePath.join(w.projects, ".worktrees", "web", "one");
      git(w.project, "worktree", "add", "-q", "-b", "one", worktree);
      git(w.project, "config", "extensions.worktreeConfig", "true");
      const fsmonitor = w.trap("fsmonitor");
      NodeFS.writeFileSync(
        NodePath.join(w.project, ".git", "worktrees", "one", "config.worktree"),
        `[core]\n\tfsmonitor = ${fsmonitor.script}\n`,
      );
      const routed = yield* hostGit(w.routeFile);
      refusal(
        yield* Effect.exit(routed.run(worktree, ["status", "--porcelain"])),
        /config\.worktree is a worktree's own config, which its VM could write/,
      );
      assert.isFalse(fsmonitor.ran());

      const allowed = world({ worktreeConfig: true });
      const theirs = NodePath.join(allowed.projects, ".worktrees", "web", "one");
      git(allowed.project, "worktree", "add", "-q", "-b", "one", theirs);
      NodeFS.writeFileSync(
        NodePath.join(allowed.project, ".git", "worktrees", "one", "config.worktree"),
        `[core]\n\tfsmonitor = ${fsmonitor.script}\n`,
      );
      const kept = yield* hostGit(allowed.routeFile);
      assert.equal((yield* kept.run(theirs, ["status", "--porcelain"])).exitCode, 0);
      assert.isFalse(fsmonitor.ran(), "allowed, it still runs no fsmonitor");
    }),
  );

  it.effect("a submodule's own git is refused unless the route names it", () =>
    Effect.gen(function* () {
      const w = world();
      const module = NodePath.join(w.project, ".git", "modules", "libs", "core");
      NodeFS.mkdirSync(NodePath.join(module, "hooks"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(module, "config"), "[core]\n\tbare = false\n");
      const hook = w.trap("post-checkout");
      NodeFS.copyFileSync(hook.script, NodePath.join(module, "hooks", "post-checkout"));
      const routed = yield* hostGit(w.routeFile);
      refusal(
        yield* Effect.exit(routed.run(w.project, ["status", "--porcelain"])),
        /modules\/libs\/core is a submodule's own git, which its VM could write/,
      );

      const allowed = world({ submodules: ["libs/core"] });
      const theirs = NodePath.join(allowed.project, ".git", "modules", "libs", "core");
      NodeFS.mkdirSync(NodePath.join(theirs, "hooks"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(theirs, "config"), "[core]\n\tbare = false\n");
      const kept = yield* hostGit(allowed.routeFile);
      assert.equal((yield* kept.run(allowed.project, ["status", "--porcelain"])).exitCode, 0);
    }),
  );

  it.effect("a repository of its own inside the project's folders is refused", () =>
    Effect.gen(function* () {
      const w = world();
      const nested = NodePath.join(w.project, "vendor", "lib");
      NodeFS.mkdirSync(nested, { recursive: true });
      git(nested, "init", "-q", "-b", "main");
      const routed = yield* hostGit(w.routeFile);
      refusal(
        yield* Effect.exit(routed.run(nested, ["status", "--porcelain"])),
        /vendor\/lib is a repository of its own in .*web's folders/,
      );
      refusal(
        yield* Effect.exit(routed.run(w.project, ["-C", "vendor/lib", "status", "--porcelain"])),
        /vendor\/lib is a repository of its own/,
      );
    }),
  );
});

describe("host git elsewhere is as it was", () => {
  it.effect("an unrouted project keeps its hooks; no route file, nothing changes", () =>
    Effect.gen(function* () {
      const w = world();
      const hook = w.trap("pre-commit");
      const hookPath = NodePath.join(w.other, ".git", "hooks", "pre-commit");
      NodeFS.writeFileSync(hookPath, `#!/bin/sh\n${JSON.stringify(hook.script)}\nexit 0\n`, {
        mode: 0o755,
      });
      const routed = yield* hostGit(w.routeFile);
      NodeFS.writeFileSync(NodePath.join(w.other, "file.txt"), "changed\n");
      yield* routed.run(w.other, ["commit", "-q", "-am", "theirs"]);
      assert.isTrue(hook.ran(), "the other project's hook ran");

      const plain = yield* hostGit(null);
      const head = (yield* plain.run(w.project, ["rev-parse", "HEAD"])).stdout.trim();
      assert.equal(head, git(w.project, "rev-parse", "HEAD"));
    }),
  );

  it.effect("a route file that can't be taken refuses every git call", () =>
    Effect.gen(function* () {
      const w = world();
      const routed = yield* hostGit(NodePath.join(w.root, "missing.json"));
      refusal(
        yield* Effect.exit(routed.run(w.other, ["status", "--porcelain"])),
        /INVAPP_VM_ROUTE names .*missing\.json, which isn't there/,
      );
    }),
  );

  it.effect("VcsProcess's own layer routes by INVAPP_VM_ROUTE", () =>
    Effect.gen(function* () {
      const w = world();
      const vcs = yield* Effect.service(VcsProcess.VcsProcess).pipe(
        Effect.provide(
          vcsLayer.pipe(
            Layer.provide(
              Layer.succeed(HostProcess.Environment, {
                ...process.env,
                // Root's route file in production: a folder that isn't there, not one of the test's own.
                INVAPP_VM_ROUTE: "/nonexistent/invz/vm-route.json",
              }),
            ),
          ),
        ),
      );
      refusal(
        yield* Effect.exit(
          vcs.run({ operation: "HostGit.test", command: "git", args: ["status"], cwd: w.other }),
        ),
        /which isn't there/,
      );
    }),
  );
});
