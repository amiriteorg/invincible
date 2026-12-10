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
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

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

const plainPath = (value: unknown): value is string =>
  typeof value === "string" &&
  NodePath.isAbsolute(value) &&
  !value.includes("\0") &&
  NodePath.normalize(value) === value;

const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

const real = (path: string) => {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return path;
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
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return {
      kind: "refused",
      reason: `the route file ${routeFile} can't be read: ${String(error)}`,
    };
  }
  const file = data as { readonly client?: unknown; readonly routes?: unknown };
  const routes = Array.isArray(file?.routes)
    ? (file.routes as ReadonlyArray<{ project?: unknown }>)
    : null;
  if (
    routes === null ||
    !plainPath(file.client) ||
    !routes.every(
      (route) => typeof route === "object" && route !== null && plainPath(route.project),
    )
  ) {
    return { kind: "refused", reason: `the route file ${routeFile} can't be read as routes` };
  }
  if (routes.length === 0) return { kind: "host" };
  if (cwd === undefined) {
    return {
      kind: "refused",
      reason: "the launch has no working folder, and this zone routes agents to VMs",
    };
  }
  // Any name for a routed folder routes the launch: the client and the broker hold it to the route's own spelling.
  const launchedIn = [cwd, real(cwd)];
  const route = routes.find(({ project }) => {
    const path = project as string;
    const worktrees = NodePath.join(NodePath.dirname(path), ".worktrees", NodePath.basename(path));
    const folders = [path, real(path), worktrees, real(worktrees)];
    return launchedIn.some((at) => folders.some((folder) => inside(at, folder)));
  });
  if (route === undefined) return { kind: "host" };
  try {
    const problem = notRoots(file.client, owner, "the client");
    if (problem !== null) return { kind: "refused", reason: problem };
  } catch (error) {
    return { kind: "refused", reason: `the client ${file.client} can't be read: ${String(error)}` };
  }
  return { kind: "vm", client: file.client, project: route.project as string };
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
