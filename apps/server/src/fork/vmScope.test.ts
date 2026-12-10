// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import {
  AgentScope,
  type AgentScopeCommand,
  type AgentScopeShape,
} from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { routing, vmRouted } from "./vmScope.ts";

const ME = process.getuid?.() ?? 0;
const IA = (version: string) =>
  `/home/invz-z/.invincible-app/tools/invincible-agent/${version}/node_modules/invincible-agent/dist/cli.js`;

/** The scope the server runs: here, one that marks what it was given, so the host's launch can be told apart. */
const host: AgentScopeShape = {
  wrap: ({ command, args }) => Effect.succeed({ command: `host:${command}`, args: [...args] }),
  oomKilled: () => Effect.succeed(false),
  stop: () => Effect.void,
  kill: () => Effect.succeed(false),
  controlGroups: Effect.undefined,
  clear: () => Effect.void,
};

function world() {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vm-scope-")));
  const projects = NodePath.join(root, "projects");
  const project = NodePath.join(projects, "web");
  NodeFS.mkdirSync(NodePath.join(projects, ".worktrees", "web", "bots", "run1"), {
    recursive: true,
  });
  NodeFS.mkdirSync(NodePath.join(project, "src"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(projects, "other"), { recursive: true });
  const client = NodePath.join(root, "client.py");
  NodeFS.writeFileSync(client, "# the broker's client\n", { mode: 0o644 });
  const routeFile = NodePath.join(root, "vm-route.json");
  const writeRoutes = (routes: ReadonlyArray<unknown>, extra: Record<string, unknown> = {}) =>
    NodeFS.writeFileSync(
      routeFile,
      JSON.stringify({ client, socket: NodePath.join(root, "vm.sock"), routes, ...extra }),
      { mode: 0o644 },
    );
  writeRoutes([{ project, argv: ["invincible-agent", "acp"], env: {}, pass: [] }]);
  return { root, projects, project, client, routeFile, writeRoutes };
}

const launch = (
  cwd: string | undefined,
  overrides: Partial<{ name: string; args: string[] }> = {},
) => ({
  command: "/opt/invz-z/node/bin/node",
  args: overrides.args ?? [IA("0.2.0"), "acp"],
  name: overrides.name ?? "acp",
  threadId: "thread-1",
  ...(cwd === undefined ? {} : { cwd }),
});

/** Refused: a launch that runs nothing of the agent's, on the host or under its scope, and fails at once saying why. */
const refusedWith = (result: AgentScopeCommand, why: RegExp) => {
  assert.equal(result.command, "/bin/sh", `not refused: ${JSON.stringify(result)}`);
  const ran = NodeChildProcess.spawnSync(result.command, [...result.args], { encoding: "utf8" });
  assert.equal(ran.status, 78);
  assert.equal(ran.stdout, "");
  assert.match(ran.stderr, /^invz-vm: /);
  assert.match(ran.stderr, why);
};

const REPO = NodePath.resolve(import.meta.dirname, "../../../..");

describe("a project's agents in its microVM", () => {
  it.effect("no route gives identical behaviour", () =>
    Effect.gen(function* () {
      const w = world();
      const asHost = yield* host.wrap(launch(w.project));
      // No route file named: off, as it is everywhere but a zone that turns it on.
      assert.deepStrictEqual(
        yield* vmRouted(host, { routeFile: null }).wrap(launch(w.project)),
        asHost,
      );
      // A route file named but not there: a route taken back by deleting the file.
      const gone = vmRouted(host, { routeFile: NodePath.join(w.root, "none.json"), owner: ME });
      assert.deepStrictEqual(yield* gone.wrap(launch(w.project)), asHost);
      // Routes for other projects, and launches that aren't Invincible-Agent's ACP agent.
      const routed = vmRouted(host, { routeFile: w.routeFile, owner: ME });
      const other = NodePath.join(w.projects, "other");
      assert.deepStrictEqual(yield* routed.wrap(launch(other)), yield* host.wrap(launch(other)));
      const claude = {
        command: "claude",
        args: ["--acp"],
        name: "acp",
        threadId: "t",
        cwd: w.project,
      };
      assert.deepStrictEqual(yield* routed.wrap(claude), yield* host.wrap(claude));
      const terminal = launch(w.project, { name: "terminal" });
      assert.deepStrictEqual(yield* routed.wrap(terminal), yield* host.wrap(terminal));
      const overridden = launch(w.project, { args: ["/usr/local/bin/my-agent", "acp"] });
      assert.deepStrictEqual(yield* routed.wrap(overridden), yield* host.wrap(overridden));
    }),
  );

  it.effect(
    "Invincible-Agent's ACP launch in a routed project or its worktrees runs through the zone's client",
    () =>
      Effect.gen(function* () {
        const w = world();
        const routed = vmRouted(host, { routeFile: w.routeFile, owner: ME });
        // Another name for the same folder is the same project: a path the route doesn't spell is no way out.
        NodeFS.symlinkSync(w.projects, NodePath.join(w.root, "alias"));
        for (const cwd of [
          w.project,
          NodePath.join(w.project, "src"),
          NodePath.join(w.projects, ".worktrees", "web", "bots", "run1"),
          NodePath.join(w.root, "alias", "web", "src"),
        ]) {
          // The client, under the scope the server gives every agent, never the agent itself.
          assert.deepStrictEqual(yield* routed.wrap(launch(cwd)), {
            command: "host:/usr/bin/python3",
            args: ["-I", w.client, w.routeFile, w.project],
          });
        }
      }),
  );

  it.effect("a refused route never falls back to the host", () =>
    Effect.gen(function* () {
      const w = world();
      // The route file must be root's (here, the test's user stands in for root) and written by it alone.
      refusedWith(
        yield* vmRouted(host, { routeFile: w.routeFile, owner: ME + 1 }).wrap(launch(w.project)),
        /isn't root's/,
      );
      for (const mode of [0o664, 0o646, 0o666]) {
        NodeFS.chmodSync(w.routeFile, mode);
        refusedWith(
          yield* vmRouted(host, { routeFile: w.routeFile, owner: ME }).wrap(launch(w.project)),
          /others can write it/,
        );
      }
      NodeFS.chmodSync(w.routeFile, 0o644);
      // So must the client it names.
      NodeFS.chmodSync(w.client, 0o664);
      refusedWith(
        yield* vmRouted(host, { routeFile: w.routeFile, owner: ME }).wrap(launch(w.project)),
        /others can write it/,
      );
      NodeFS.chmodSync(w.client, 0o644);
      // Their folder too: one others can write lets them swap the file, or take it away, which would turn the route off.
      NodeFS.chmodSync(w.root, 0o777);
      refusedWith(
        yield* vmRouted(host, { routeFile: w.routeFile, owner: ME }).wrap(launch(w.project)),
        /folder .* others can write it/,
      );
      refusedWith(
        yield* vmRouted(host, { routeFile: NodePath.join(w.root, "none.json"), owner: ME }).wrap(
          launch(w.project),
        ),
        /folder .* others can write it/,
      );
      NodeFS.chmodSync(w.root, 0o700);
      // A link is refused, whoever owns what it points at.
      const linked = NodePath.join(w.root, "linked.json");
      NodeFS.symlinkSync(w.routeFile, linked);
      refusedWith(
        yield* vmRouted(host, { routeFile: linked, owner: ME }).wrap(launch(w.project)),
        /isn't a regular file/,
      );
      // A route file that can't be read as routes: no launch of Invincible-Agent's is taken to be the host's.
      NodeFS.writeFileSync(w.routeFile, "{ not json");
      refusedWith(
        yield* vmRouted(host, { routeFile: w.routeFile, owner: ME }).wrap(launch(w.project)),
        /can't be read/,
      );
      w.writeRoutes([{ project: "relative/web", argv: ["x"] }]);
      refusedWith(
        yield* vmRouted(host, { routeFile: w.routeFile, owner: ME }).wrap(launch(w.project)),
        /can't be read/,
      );
      // With routes, a launch whose folder isn't known can't be shown to be outside them.
      w.writeRoutes([{ project: w.project, argv: ["invincible-agent", "acp"] }]);
      refusedWith(
        yield* vmRouted(host, { routeFile: w.routeFile, owner: ME }).wrap(launch(undefined)),
        /no working folder/,
      );
    }),
  );

  it.effect(
    "a launch's folder is matched as it really is, by whole names: no `..`, prefix or link changes its project",
    () =>
      Effect.gen(function* () {
        const w = world();
        const routed = vmRouted(host, { routeFile: w.routeFile, owner: ME });
        const toClient = {
          command: "host:/usr/bin/python3",
          args: ["-I", w.client, w.routeFile, w.project],
        };
        // A folder whose name only starts with the project's is another project.
        const webapp = NodePath.join(w.projects, "webapp");
        NodeFS.mkdirSync(webapp);
        assert.deepStrictEqual(
          yield* routed.wrap(launch(webapp)),
          yield* host.wrap(launch(webapp)),
        );
        // `..` out of the project is out of it, and back in is in it.
        const out = `${w.project}/../other`;
        assert.deepStrictEqual(yield* routed.wrap(launch(out)), yield* host.wrap(launch(out)));
        assert.deepStrictEqual(
          yield* routed.wrap(launch(`${w.projects}/other/../web/src`)),
          toClient,
        );
        // A link is where it leads: out of the project from inside it, or into it from outside.
        const leading = NodePath.join(w.project, "elsewhere");
        NodeFS.symlinkSync(NodePath.join(w.projects, "other"), leading);
        assert.deepStrictEqual(
          yield* routed.wrap(launch(leading)),
          yield* host.wrap(launch(leading)),
        );
        NodeFS.symlinkSync(w.project, NodePath.join(w.root, "into"));
        assert.deepStrictEqual(yield* routed.wrap(launch(NodePath.join(w.root, "into"))), toClient);
        // A folder that can't be resolved can't be shown to be outside every route.
        refusedWith(
          yield* routed.wrap(launch(NodePath.join(w.root, "nowhere"))),
          /can't be resolved/,
        );
      }),
  );

  it.effect(
    "a route file holds its shape and one route for a project, each by its real path; anything else refuses every launch",
    () =>
      Effect.gen(function* () {
        const w = world();
        const routed = vmRouted(host, { routeFile: w.routeFile, owner: ME });
        const other = NodePath.join(w.projects, "other");
        const entry = (project: string, more: Record<string, unknown> = {}) => ({
          project,
          argv: ["invincible-agent", "acp"],
          env: {},
          pass: [],
          ...more,
        });
        // The same project twice, or one inside another's folders: which route a launch takes is never a guess.
        for (const routes of [
          [entry(w.project), entry(w.project)],
          [entry(w.project), entry(NodePath.join(w.project, "src"))],
          [entry(w.project), entry(NodePath.join(w.projects, ".worktrees", "web", "bots"))],
        ]) {
          w.writeRoutes(routes);
          refusedWith(yield* routed.wrap(launch(other)), /overlap/);
        }
        // A project named by another path than its own, or one that isn't there.
        // (A link to the project alone: its worktrees, beside the link, aren't there to be checked.)
        NodeFS.symlinkSync(w.project, NodePath.join(w.root, "web"));
        w.writeRoutes([entry(NodePath.join(w.root, "web"))]);
        refusedWith(yield* routed.wrap(launch(other)), /route for .* isn't its real path/);
        w.writeRoutes([entry(NodePath.join(w.projects, "gone"))]);
        refusedWith(yield* routed.wrap(launch(other)), /can't be resolved/);
        // Its worktrees, where they are, by their real path too.
        const worktrees = NodePath.join(w.projects, ".worktrees", "web");
        NodeFS.renameSync(worktrees, `${worktrees}.real`);
        NodeFS.symlinkSync(`${worktrees}.real`, worktrees);
        w.writeRoutes([entry(w.project)]);
        refusedWith(yield* routed.wrap(launch(other)), /isn't its real path/);
        NodeFS.unlinkSync(worktrees);
        NodeFS.renameSync(`${worktrees}.real`, worktrees);
        // An entry of another shape: no command, a variable that can't be one, a pass that isn't a list, no socket.
        for (const wrong of [
          [entry(w.project, { argv: [] })],
          [entry(w.project, { env: { "NOT A NAME": "x" } })],
          [entry(w.project, { pass: "GH_TOKEN" })],
        ]) {
          w.writeRoutes(wrong);
          refusedWith(yield* routed.wrap(launch(other)), /can't be read as routes/);
        }
        NodeFS.writeFileSync(
          w.routeFile,
          JSON.stringify({ client: w.client, routes: [entry(w.project)] }),
        );
        refusedWith(yield* routed.wrap(launch(other)), /can't be read as routes/);
        // As it should be, the same file routes again.
        w.writeRoutes([entry(w.project)]);
        assert.deepStrictEqual(yield* routed.wrap(launch(other)), yield* host.wrap(launch(other)));
      }),
  );

  it.effect(
    "the server's scope is the routed one, over the scope it wraps, as the zone's unit names the file",
    () =>
      Effect.gen(function* () {
        const w = world();
        const scope = (env: NodeJS.ProcessEnv) =>
          Effect.service(AgentScope).pipe(
            Effect.provide(routing(Layer.succeed(AgentScope, host), ME)),
            Effect.provideService(HostProcess.Environment, env),
          );
        const named = yield* scope({ INVAPP_VM_ROUTE: ` ${w.routeFile} ` });
        assert.deepStrictEqual(yield* named.wrap(launch(w.project)), {
          command: "host:/usr/bin/python3",
          args: ["-I", w.client, w.routeFile, w.project],
        });
        for (const env of [{}, { INVAPP_VM_ROUTE: "  " }, { T3CODE_VM_ROUTE: w.routeFile }]) {
          const off = yield* scope(env);
          assert.deepStrictEqual(
            yield* off.wrap(launch(w.project)),
            yield* host.wrap(launch(w.project)),
          );
        }
      }),
  );

  // The ACP runtime asks the scope for each launch but one it contains itself (`ownDescendantProcessGroups`, on Linux), or
  // one through a shell (Windows'), which would run a routed agent on the host with no refusal: nothing the server runs
  // may set it.
  it("every agent launch reaches the scope: no code outside tests sets ownDescendantProcessGroups", () => {
    const setting = [
      "apps/server/src",
      ...NodeFS.readdirSync(NodePath.join(REPO, "packages")).map((name) => `packages/${name}/src`),
    ]
      .filter((folder) => NodeFS.existsSync(NodePath.join(REPO, folder)))
      .flatMap((folder) =>
        NodeFS.readdirSync(NodePath.join(REPO, folder), { recursive: true, encoding: "utf8" })
          .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$|(^|\/)testkit\//.test(file))
          .map((file) => `${folder}/${file}`),
      )
      .filter((file) =>
        NodeFS.readFileSync(NodePath.join(REPO, file), "utf8").includes(
          "ownDescendantProcessGroups",
        ),
      );
    assert.deepStrictEqual(setting, ["packages/provider-acp/src/server/AcpSessionRuntime.ts"]);
  });
});
