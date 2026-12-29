// Fork: what a workflow takes, read from its payload's schema, so a client can ask for it in a form (FORK.md).
import type { WorkflowField } from "@t3tools/contracts/workflow";
import type * as Schema from "effect/Schema";

import { jsonSchemaOf } from "../workflows/workflow.ts";

type Json = Record<string, unknown>;

const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

/** The schema itself where one is only named, and the value's own where it may also be null. */
const resolved = (schema: unknown, defs: Json, depth = 0): Json => {
  if (!isJson(schema) || depth > 8) return {};
  if (typeof schema.$ref === "string") {
    const name = decodeURIComponent(schema.$ref.split("/").at(-1) ?? "");
    return { ...resolved(defs[name], defs, depth + 1), ...schema, $ref: undefined };
  }
  const present = listOf(schema.anyOf).filter((each) => !isJson(each) || each.type !== "null");
  if (present.length !== 1) return schema;
  const { anyOf: _, ...around } = schema;
  return { ...resolved(present[0], defs, depth + 1), ...around };
};

const kindOf = (name: string, schema: Json): Pick<WorkflowField, "kind" | "choices"> => {
  const choices = listOf(schema.enum);
  if (choices.length > 0 && choices.every((choice) => typeof choice === "string")) {
    return { kind: "choice", choices };
  }
  switch (schema.type) {
    case "string":
      return { kind: name === "project" ? "project" : "text" };
    case "number":
    case "integer":
      return { kind: "number" };
    case "boolean":
      return { kind: "boolean" };
    case "object": {
      const required = listOf(schema.required);
      return {
        kind:
          required.length === 2 && required.includes("instanceId") && required.includes("model")
            ? "model"
            : "json",
      };
    }
    default:
      return { kind: "json" };
  }
};

/** Undefined for a payload that isn't an object of named values, or has no JSON Schema: a client then asks for JSON. */
export const workflowFields = (payload: Schema.Top): ReadonlyArray<WorkflowField> | undefined => {
  let document: Json;
  try {
    document = jsonSchemaOf(payload);
  } catch {
    return undefined;
  }
  const defs = isJson(document.$defs) ? document.$defs : {};
  const top = resolved(document, defs);
  if (top.type !== "object" || !isJson(top.properties) || isJson(top.additionalProperties)) {
    return undefined;
  }
  const required = listOf(top.required);
  return Object.entries(top.properties).map(([name, schema]) => {
    const value = resolved(schema, defs);
    return {
      name,
      ...kindOf(name, value),
      required: required.includes(name),
      ...(typeof value.description === "string" ? { description: value.description } : {}),
    };
  });
};
