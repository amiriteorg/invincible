// @effect-diagnostics nodeBuiltinImport:off
/**
 * A project's agents in its own microVM (FORK.md, "A project's microVM"): the server's AgentScope, but an Invincible-Agent
 * ACP launch in a project the zone's root-owned route file names runs through the zone's broker client, in that VM. Off
 * unless `INVAPP_VM_ROUTE` names the file, which is read at each launch. A route that can't be taken refuses: never the host.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  AgentScope,
  type AgentScopeCommand,
  type AgentScopeShape,
} from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as AgentScopeLive from "../process/agentScope.ts";

const PYTHON = "/usr/bin/python3";
const AGENT_CLI = "/node_modules/invincible-agent/dist/cli.js";
const REFUSED = 78;

type Decision =
  | { readonly kind: "host" }
  | { readonly kind: "vm"; readonly client: string; readonly project: string }
  | { readonly kind: "refused"; readonly reason: string };

const isAgentAcp = (input: Parameters<AgentScopeShape["wrap"]>[0]) =>
  input.name === "acp" &&
  input.args.length === 2 &&
  input.args[1] === "acp" &&
  input.args[0]!.endsWith(AGENT_CLI);

const plainPath = (value: string) =>
  NodePath.isAbsolute(value) && !value.includes("\0") && NodePath.normalize(value) === value;

const AbsolutePath = Schema.String.check(
  Schema.makeFilter(plainPath, { expected: "an absolute path, as normalized" }),
);
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const VariableName = Schema.String.check(Schema.isPattern(NAME));
// A record drops a key its key schema refuses, where a variable that can't be named must refuse the file.
const Variables = Schema.Record(Schema.String, Schema.String).check(
  Schema.makeFilter(
    (env: Record<string, string>) => Object.keys(env).every((key) => NAME.test(key)),
    {
      expected: "variables named with letters, digits and _",
    },
  ),
);
// As fork/ultra/vm/client.py takes them: the command in the VM, its environment, and the server's variables it passes.
const Route = Schema.Struct({
  project: AbsolutePath,
  argv: Schema.NonEmptyArray(
    Schema.String.check(
      Schema.makeFilter((arg: string) => !arg.includes("\0"), { expected: "no NUL" }),
    ),
  ),
  env: Schema.optional(Variables),
  pass: Schema.optional(Schema.Array(VariableName)),
});
const RouteFile = Schema.Struct({
  client: AbsolutePath,
  socket: AbsolutePath,
  routes: Schema.Array(Route),
});
const decodeRouteFile = Schema.decodeUnknownExit(Schema.fromJsonString(RouteFile));

/** Whole names: `/p/a` holds `/p/a/b`, never `/p/ab`. Both paths real ones, so no `..` or link is left in either. */
const inside = (path: string, folder: string) =>
  path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);

const real = (path: string) => {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return null;
  }
};

/** Why root alone can't be said to hold `path` and the folder it is in, or null. */
function notRoots(path: string, owner: number, what: string): string | null {
  const folder = NodeFS.statSync(NodePath.dirname(path));
  if (folder.uid !== owner) return `the folder ${NodePath.dirname(path)} of ${what} isn't root's`;
  if ((folder.mode & 0o022) !== 0) {
    return `the folder ${NodePath.dirname(path)} of ${what} is root's, but others can write it`;
  }
  const stat = NodeFS.lstatSync(path);
  if (!stat.isFile()) return `${what} ${path} isn't a regular file`;
  if (stat.uid !== owner) return `${what} ${path} isn't root's`;
  if ((stat.mode & 0o022) !== 0) return `${what} ${path} is root's, but others can write it`;
  return null;
}

/**
 * Each route's folders, its project's and its worktrees', as real paths: each named by its real path, the project
 * there, the worktrees there or not yet made; and no two routes' folders one inside another. Why not, or the folders.
 */
function routeFolders(projects: ReadonlyArray<string>): string | Array<readonly [string, string]> {
  const folders: Array<readonly [string, string]> = [];
  for (const project of projects) {
    const there = real(project);
    if (there === null) return `the route for ${project} can't be resolved: no such folder`;
    if (there !== project) return `the route for ${project} isn't its real path, ${there}`;
    const worktrees = NodePath.join(
      NodePath.dirname(project),
      ".worktrees",
      NodePath.basename(project),
    );
    const made = real(worktrees);
    if (made !== null && made !== worktrees) {
      return `the worktrees ${worktrees} of ${project} isn't its real path, ${made}`;
    }
    const clash = folders.find((known) =>
      known.some((theirs) =>
        [project, worktrees].some((ours) => inside(ours, theirs) || inside(theirs, ours)),
      ),
    );
    if (clash !== undefined) {
      return `the routes for ${clash[0]} and ${project} overlap: a launch in both would take one by chance`;
    }
    folders.push([project, worktrees]);
  }
  return folders;
}

function decide(routeFile: string, owner: number, cwd: string | undefined): Decision {
  if (!plainPath(routeFile)) {
    return { kind: "refused", reason: `the route file ${routeFile} isn't an absolute path` };
  }
  let text: string;
  try {
    const problem = notRoots(routeFile, owner, "the route file");
    if (problem !== null) return { kind: "refused", reason: problem };
    text = NodeFS.readFileSync(routeFile, "utf8");
  } catch (error) {
    // No file in root's folder is no route: how one is taken back, with no restart.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "host" };
    return {
      kind: "refused",
      reason: `the route file ${routeFile} can't be read: ${String(error)}`,
    };
  }
  const decoded = decodeRouteFile(text);
  if (decoded._tag === "Failure") {
    const why = Cause.pretty(decoded.cause).split("\n").slice(0, 4).join(" ").slice(0, 400);
    return {
      kind: "refused",
      reason: `the route file ${routeFile} can't be read as routes: ${why}`,
    };
  }
  const file = decoded.value;
  if (file.routes.length === 0) return { kind: "host" };
  const folders = routeFolders(file.routes.map(({ project }) => project));
  if (typeof folders === "string") return { kind: "refused", reason: folders };
  if (cwd === undefined) {
    return {
      kind: "refused",
      reason: "the launch has no working folder, and this zone routes agents to VMs",
    };
  }
  const at = real(cwd);
  if (at === null) {
    return {
      kind: "refused",
      reason: `the launch's folder ${cwd} can't be resolved, and this zone routes agents to VMs`,
    };
  }
  const route = folders.find(
    ([project, worktrees]) => inside(at, project) || inside(at, worktrees),
  );
  if (route === undefined) return { kind: "host" };
  try {
    const problem = notRoots(file.client, owner, "the client");
    if (problem !== null) return { kind: "refused", reason: problem };
  } catch (error) {
    return {
      kind: "refused",
      reason: `the client ${file.client} can't be read: ${String(error)}`,
    };
  }
  return { kind: "vm", client: file.client, project: route[0] };
}

/** A launch that fails at once, saying why on stderr: what a route that can't be taken gives in place of the agent. */
const refusal = (reason: string): AgentScopeCommand => ({
  command: "/bin/sh",
  args: ["-c", `printf 'invz-vm: %s\\n' "$1" >&2; exit ${REFUSED}`, "invz-vm", reason],
});

/**
 * `inner`, with the launches `routeFile` routes sent to their project's VM: Invincible-Agent's ACP agent, in a routed
 * project or its worktrees, runs as the zone's client under `inner`'s scope. `owner` is root's uid, which the route file
 * and the client must have; null `routeFile` is `inner` as it is.
 */
export function vmRouted(
  inner: AgentScopeShape,
  options: { readonly routeFile: string | null; readonly owner?: number },
): AgentScopeShape {
  const routeFile = options.routeFile;
  if (routeFile === null) return inner;
  const owner = options.owner ?? 0;
  return {
    ...inner,
    wrap: (input) =>
      Effect.suspend(() => {
        if (!isAgentAcp(input)) return inner.wrap(input);
        const decision = decide(routeFile, owner, input.cwd);
        if (decision.kind === "host") return inner.wrap(input);
        if (decision.kind === "refused") return Effect.succeed(refusal(decision.reason));
        return inner.wrap({
          ...input,
          command: PYTHON,
          args: ["-I", decision.client, routeFile, decision.project],
        });
      }),
  };
}

/** The route file the zone's unit names, or null: off. */
const zoneRouteFile = Effect.map(HostProcess.Environment, (env) => {
  // The built name, in source too: no rebrand touches a fork folder's file (fork/rebrand.ts, isRebranded).
  const named = env.INVAPP_VM_ROUTE?.trim();
  return named === undefined || named === "" ? null : named;
});

/**
 * `below`, with the zone's routes: its AgentScope wrapped by `vmRouted`, which takes its place for every layer above.
 * `owner` is root's uid but in tests.
 */
export const routing = <ROut, E, RIn>(below: Layer.Layer<ROut, E, RIn>, owner = 0) =>
  Layer.effect(
    AgentScope,
    Effect.gen(function* () {
      const inner = yield* AgentScope;
      return vmRouted(inner, { routeFile: yield* zoneRouteFile, owner });
    }),
  ).pipe(Layer.provideMerge(below));

/** The server's AgentScope: upstream's (process/agentScope.ts), with the zone's routes. */
export const layer = routing(AgentScopeLive.layer);
