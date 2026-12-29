/* oxlint-disable t3code/no-untranslated-copy -- the fork's Start run copy stays English until its words join the catalogs (FORK.md) */
// Fork: starting a workflow run by hand from a client, shared by web and the phone.
import type { ServerProvider } from "@t3tools/contracts/server";
import type { WorkflowField, WorkflowSummary } from "@t3tools/contracts/workflow";

export type WorkflowStartInput =
  | { readonly ok: true; readonly input: unknown }
  | { readonly ok: false; readonly error: string };

/** A run's payload as typed: nothing is `{}`; anything else must be JSON, which the server checks against the workflow. */
export function parseWorkflowStartInput(text: string): WorkflowStartInput {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, input: {} };
  try {
    return { ok: true, input: JSON.parse(trimmed) as unknown };
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return { ok: false, error: `The input isn't valid JSON: ${reason}` };
  }
}

/** Every registered workflow by name: any of them may be started by hand, triggered or not. */
export function startableWorkflows(
  workflows: ReadonlyArray<WorkflowSummary>,
): ReadonlyArray<WorkflowSummary> {
  return [...workflows].sort((left, right) => left.name.localeCompare(right.name));
}

/** What starts it besides a person, in words, for the picker. */
export function workflowStartHint(workflow: WorkflowSummary): string {
  return workflow.triggers.length === 0
    ? "Started by hand"
    : `Also: ${workflow.triggers.join(", ")}`;
}

/** What a form holds for each field, as text: a model is its option's value, and "" is nothing given. */
export type WorkflowFormValues = Readonly<Record<string, string>>;

export interface WorkflowFieldOption {
  readonly value: string;
  readonly label: string;
}

/** "branchPrefix" as "Branch prefix". */
export function workflowFieldLabel(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const modelValue = (instanceId: string, model: string) => JSON.stringify([instanceId, model]);

/** What a field is picked from, or null for one that is typed. An optional field's first option is to leave it out. */
export function workflowFieldOptions(
  field: WorkflowField,
  from: {
    readonly projects: ReadonlyArray<{ readonly title: string; readonly workspaceRoot: string }>;
    readonly providers: ReadonlyArray<ServerProvider>;
  },
): ReadonlyArray<WorkflowFieldOption> | null {
  const options = (): ReadonlyArray<WorkflowFieldOption> => {
    switch (field.kind) {
      case "project":
        return from.projects.map((project) => ({
          value: project.workspaceRoot,
          label: from.projects.some(
            (other) =>
              other.title === project.title && other.workspaceRoot !== project.workspaceRoot,
          )
            ? `${project.title} (${project.workspaceRoot})`
            : project.title,
        }));
      case "boolean":
        return [
          { value: "true", label: "Yes" },
          { value: "false", label: "No" },
        ];
      case "choice":
        return (field.choices ?? []).map((choice) => ({ value: choice, label: choice }));
      case "model":
        return from.providers
          .filter((provider) => provider.enabled && provider.installed)
          .flatMap((provider) =>
            provider.models.map((model) => ({
              value: modelValue(provider.instanceId, model.slug),
              label: `${provider.displayName ?? provider.instanceId} · ${model.name}`,
            })),
          );
      default:
        return [];
    }
  };
  const found = options();
  if (found.length === 0) return null;
  return field.required ? found : [{ value: "", label: "Default" }, ...found];
}

/** The form a workflow starts with: its only project is already picked. */
export function initialWorkflowValues(
  fields: ReadonlyArray<WorkflowField>,
  projects: ReadonlyArray<{ readonly workspaceRoot: string }>,
): WorkflowFormValues {
  const only = projects.length === 1 ? projects[0]!.workspaceRoot : "";
  return Object.fromEntries(
    fields
      .filter((field) => field.kind === "project" && field.required && only !== "")
      .map((field) => [field.name, only]),
  );
}

type FieldValue =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string };

function fieldValue(field: WorkflowField, text: string): FieldValue {
  const label = workflowFieldLabel(field.name);
  switch (field.kind) {
    case "project":
    case "text":
    case "choice":
      return { ok: true, value: text };
    case "boolean":
      return { ok: true, value: text === "true" };
    case "number": {
      const value = Number(text);
      return Number.isFinite(value)
        ? { ok: true, value }
        : { ok: false, error: `${label} must be a number.` };
    }
    case "model": {
      // Typed, not picked, where the server lists no models: `instance model`.
      const picked = parseWorkflowStartInput(text);
      const pair: unknown = picked.ok ? picked.input : text.trim().split(/\s+/);
      return Array.isArray(pair) && pair.length === 2
        ? { ok: true, value: { instanceId: pair[0] as unknown, model: pair[1] as unknown } }
        : { ok: false, error: `${label} must be an agent and a model, such as "codex gpt-5".` };
    }
    default: {
      const parsed = parseWorkflowStartInput(text);
      return parsed.ok
        ? { ok: true, value: parsed.input }
        : { ok: false, error: `${label} isn't valid JSON.` };
    }
  }
}

/** A run's payload from its form: what was left empty is left out, and a required value must be there. */
export function workflowInputOf(
  fields: ReadonlyArray<WorkflowField>,
  values: WorkflowFormValues,
): WorkflowStartInput {
  const input: Record<string, unknown> = {};
  for (const field of fields) {
    const text = values[field.name] ?? "";
    if (text.trim() === "") {
      if (field.required) {
        return { ok: false, error: `${workflowFieldLabel(field.name)} is needed.` };
      }
      continue;
    }
    const value = fieldValue(field, text);
    if (!value.ok) return value;
    input[field.name] = value.value;
  }
  return { ok: true, input };
}

/** The form's values as JSON to edit: whatever is filled in and can be read so far. */
export function workflowJsonOf(
  fields: ReadonlyArray<WorkflowField>,
  values: WorkflowFormValues,
): string {
  const input: Record<string, unknown> = {};
  for (const field of fields) {
    const text = values[field.name] ?? "";
    if (text.trim() === "") continue;
    const value = fieldValue(field, text);
    input[field.name] = value.ok ? value.value : text;
  }
  return JSON.stringify(input, null, 2);
}

/** JSON back in the form, or null when the form can't show all of it. */
export function workflowValuesOf(
  fields: ReadonlyArray<WorkflowField>,
  json: string,
): WorkflowFormValues | null {
  const parsed = parseWorkflowStartInput(json);
  if (!parsed.ok || typeof parsed.input !== "object" || parsed.input === null) return null;
  if (Array.isArray(parsed.input)) return null;
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed.input)) {
    const field = fields.find((candidate) => candidate.name === name);
    if (field === undefined) return null;
    const text = fieldText(field, value);
    if (text === null) return null;
    values[name] = text;
  }
  return values;
}

function fieldText(field: WorkflowField, value: unknown): string | null {
  switch (field.kind) {
    case "project":
    case "text":
      // An empty field is one left out, which "" isn't.
      return typeof value === "string" && value.trim() !== "" ? value : null;
    case "choice":
      return typeof value === "string" && field.choices?.includes(value) === true ? value : null;
    case "boolean":
      return typeof value === "boolean" ? String(value) : null;
    case "number":
      return typeof value === "number" ? String(value) : null;
    case "model": {
      if (typeof value !== "object" || value === null) return null;
      const { instanceId, model, ...rest } = value as Record<string, unknown>;
      return typeof instanceId === "string" &&
        typeof model === "string" &&
        Object.keys(rest).length === 0
        ? modelValue(instanceId, model)
        : null;
    }
    default:
      return JSON.stringify(value, null, 2);
  }
}
