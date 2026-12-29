/* oxlint-disable effecttsgo/node-builtin-import -- a hook judges each tool call synchronously, on paths alone. */
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { HookCallback, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { GuardRule, GuardRules } from "@t3tools/contracts/guardRules";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

/** Drivers whose adapter checks each tool call against the rules; every other agent asks before each action. */
const ENFORCING_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent"]);

/** The rules a project's threads run under: its own when it sets them, else the server's. */
export function projectGuardRules(settings: ServerSettings, projectId: ProjectId): GuardRules {
  return resolveProjectSettings(settings, projectId).settings.guardRules;
}

/** An agent that can't check rules runs a guarded thread asking before every action instead. */
export function guardedRuntimeMode(
  runtimeMode: RuntimeMode,
  rules: GuardRules,
  driverKind: ProviderDriverKind | undefined,
): RuntimeMode {
  return rules.length === 0 || (driverKind !== undefined && ENFORCING_DRIVERS.has(driverKind))
    ? runtimeMode
    : "approval-required";
}

/** Whether guard rules, not the thread's own mode, put this agent in Supervised. */
export function guardRulesSupervise(
  threadMode: RuntimeMode,
  rules: GuardRules | undefined,
  driverKind: ProviderDriverKind,
): boolean {
  return (
    rules !== undefined &&
    rules.length > 0 &&
    threadMode !== "approval-required" &&
    !ENFORCING_DRIVERS.has(driverKind)
  );
}

export const GUARD_RULES_SUPERVISED_NOTICE = {
  type: "system_notice",
  title: "Guard rules switched this thread to Supervised",
  message:
    "This agent can't check guard rules itself, so it asks before every action while they apply.",
} as const;

const escapeRegExp = (text: string) => text.replace(/[.+^${}()|[\]\\]/g, "\\$&");

// `**` crosses folders and `**/` may match none; `*` and `?` stay in one unless `anyChar`.
function globSource(pattern: string, anyChar: boolean): string {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*" && pattern[index + 1] === "*") {
      index += 1;
      if (pattern[index + 1] === "/") {
        index += 1;
        source += "(?:.*/)?";
      } else {
        source += ".*";
      }
    } else if (char === "*") {
      source += anyChar ? ".*" : "[^/]*";
    } else if (char === "?") {
      source += anyChar ? "." : "[^/]";
    } else {
      source += escapeRegExp(char);
    }
  }
  return source;
}

// What runs before a command without being it: variables set for it, and sudo, env and the like.
const PREFIX =
  /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)|sudo|env|command|exec|nohup|time)\s+)+/;
const SHELL_STRING = /^(?:ba|z|da|k)?sh\s+-c\s+(["'])([\s\S]*)\1$/;

/** Each command a shell line runs, as far as its text shows: split at `&&`, `||`, `;`, `|`, `&`, `$(` and backticks. */
export function commandParts(command: string): ReadonlyArray<string> {
  return command.split(/\|\||&&|\$\(|[;|&\n`]/).flatMap((raw) => {
    const part = raw
      .replace(/^[\s({]+|[\s)}]+$/g, "")
      .replace(/\s+/g, " ")
      .replace(PREFIX, "");
    if (part.length === 0) return [];
    const inner = SHELL_STRING.exec(part)?.[2];
    return inner === undefined ? [part] : [part, ...commandParts(inner)];
  });
}

const commandMatcher = (pattern: string) =>
  new RegExp(`^${globSource(pattern.replace(/\s+/g, " "), true)}(?: .*)?$`);

export interface GuardRoots {
  readonly cwd: string;
  readonly extraRoots?: ReadonlyArray<string>;
  readonly home?: string;
}

const slashes = (path: string) => path.split(NodePath.sep).join("/");
const within = (path: string, root: string) => {
  const relative = NodePath.relative(root, path);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
};

function writeMatcher(pattern: string, roots: GuardRoots): (path: string) => boolean {
  const home = roots.home ?? NodeOS.homedir();
  let glob = pattern.replace(/^\.\//, "");
  if (glob.endsWith("/")) glob += "**";
  const regExp = (source: string) => new RegExp(`^${globSource(source, false)}$`);
  if (glob.startsWith("/") || glob.startsWith("~/")) {
    const absolute = regExp(glob.startsWith("~/") ? slashes(home) + glob.slice(1) : glob);
    return (path) => absolute.test(slashes(path));
  }
  if (glob.includes("/")) {
    const relative = regExp(glob);
    const folders = [roots.cwd, ...(roots.extraRoots ?? [])];
    return (path) =>
      relative.test(
        slashes(NodePath.relative(folders.find((root) => within(path, root)) ?? roots.cwd, path)),
      );
  }
  const name = regExp(glob);
  return (path) => name.test(NodePath.basename(path));
}

export type GuardCall = { readonly command: string } | { readonly write: string };
export interface GuardVerdict {
  readonly action: GuardRule["action"];
  readonly rule: GuardRule;
}

/** The first deny rule the call meets, else the first ask rule, else nothing. */
export function judgeCall(
  rules: GuardRules,
  call: GuardCall,
  roots: GuardRoots,
): GuardVerdict | undefined {
  const home = roots.home ?? NodeOS.homedir();
  const parts = "command" in call ? commandParts(call.command) : [];
  const path =
    "write" in call
      ? NodePath.resolve(
          roots.cwd,
          call.write.startsWith("~/") ? NodePath.join(home, call.write.slice(2)) : call.write,
        )
      : "";
  let ask: GuardVerdict | undefined;
  for (const rule of rules) {
    let meets = false;
    if ("command" in call && rule.on === "command") {
      const matcher = commandMatcher(rule.pattern);
      meets = parts.some((part) => matcher.test(part));
    } else if ("write" in call && rule.on === "write") {
      meets = writeMatcher(rule.pattern, roots)(path);
    }
    if (!meets) continue;
    if (rule.action === "deny") return { action: "deny", rule };
    ask ??= { action: "ask", rule };
  }
  return ask;
}

export function describeVerdict({ action, rule }: GuardVerdict): string {
  const which = `${rule.on === "command" ? "command" : "write"} \`${rule.pattern}\``;
  const head =
    action === "deny" ? `Blocked by a guard rule (${which})` : `A guard rule asks first (${which})`;
  return rule.reason === undefined || rule.reason.length === 0
    ? `${head}.`
    : `${head}: ${rule.reason}`;
}

// Claude's own tools that write the file their input names.
const CLAUDE_WRITE_PATH_KEY: Readonly<Record<string, string>> = {
  Write: "file_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
};

/** A PreToolUse hook that denies, or asks about, the shell commands and file writes the rules name. */
export function claudeGuardHook(
  rules: GuardRules,
  roots: Omit<GuardRoots, "cwd"> & { readonly cwd: string | null },
): HookCallback {
  return async (input): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const toolInput = (input.tool_input ?? {}) as Readonly<Record<string, unknown>>;
    const pathKey = CLAUDE_WRITE_PATH_KEY[input.tool_name];
    const value = input.tool_name === "Bash" ? toolInput.command : pathKey && toolInput[pathKey];
    if (typeof value !== "string") return {};
    const verdict = judgeCall(
      rules,
      input.tool_name === "Bash" ? { command: value } : { write: value },
      { ...roots, cwd: roots.cwd ?? input.cwd },
    );
    return verdict === undefined
      ? {}
      : {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: verdict.action,
            permissionDecisionReason: describeVerdict(verdict),
          },
        };
  };
}
