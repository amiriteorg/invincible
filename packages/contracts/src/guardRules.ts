import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";

/**
 * What an agent may not do, or must ask about first. `command` matches each part of a shell command
 * (`a && b` is two), from its start: `git push --force` matches `git push --force origin main`.
 * `write` matches a file the agent writes: a name alone (`.env`, `*.pem`) anywhere, a path with a
 * slash from the project's folder (`../**` is anything outside it), or from `/` or `~/`.
 */
export const GuardRule = Schema.Struct({
  action: Schema.Literals(["deny", "ask"]),
  on: Schema.Literals(["command", "write"]),
  pattern: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  reason: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(500))),
});
export type GuardRule = typeof GuardRule.Type;

export const GuardRules = Schema.Array(GuardRule).check(Schema.isMaxLength(200));
export type GuardRules = typeof GuardRules.Type;
