import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import * as Api from "../workflows/api.ts";
import { workflowFields } from "./workflowFields.ts";

const Text = Schema.String.check(Schema.isPattern(/\S/));
const Model = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
});

describe("workflowFields", () => {
  it("names each value a workflow takes, what kind it is and what it means", () => {
    const fields = workflowFields(
      Schema.Struct({
        project: Schema.String.check(Schema.isPattern(/^\//)),
        report: Text.annotate({ description: "What is broken" }),
        fix: Schema.optional(
          Schema.Literals(["ask", "never"]).annotate({ description: "Whether to fix it" }),
        ),
        rounds: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
        approve: Schema.optional(Schema.Boolean),
        verifier: Schema.optional(Model.annotate({ description: "Who checks" })),
        note: Schema.NullOr(Schema.String),
        seats: Schema.optional(Schema.Array(Schema.Struct({ role: Text }))),
      }),
    );
    expect(fields).toEqual([
      { name: "project", kind: "project", required: true },
      { name: "report", kind: "text", required: true, description: "What is broken" },
      {
        name: "fix",
        kind: "choice",
        choices: ["ask", "never"],
        required: false,
        description: "Whether to fix it",
      },
      { name: "rounds", kind: "number", required: false },
      { name: "approve", kind: "boolean", required: false },
      { name: "verifier", kind: "model", required: false, description: "Who checks" },
      { name: "note", kind: "text", required: true },
      { name: "seats", kind: "json", required: false },
    ]);
  });

  it("follows a schema that is only named, and one that holds itself", () => {
    interface Tree {
      readonly name: string;
      readonly under: ReadonlyArray<Tree>;
    }
    const Tree = Schema.Struct({
      name: Schema.String,
      under: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => Tree)),
    }).annotate({ identifier: "Tree" });
    expect(workflowFields(Tree)?.map((field) => field.kind)).toEqual(["text", "json"]);
    expect(
      workflowFields(Schema.Struct({ judge: Model.annotate({ identifier: "Judge" }) })),
    ).toEqual([{ name: "judge", kind: "model", required: true }]);
  });

  it("leaves what no form can hold to JSON", () => {
    expect(workflowFields(Schema.String)).toBeUndefined();
    expect(workflowFields(Schema.Record(Schema.String, Schema.String))).toBeUndefined();
    expect(
      workflowFields(Schema.Union([Schema.Struct({ a: Text }), Schema.Struct({ b: Text })])),
    ).toBeUndefined();
    // Effect's empty struct takes any value but null.
    expect(workflowFields(Schema.Struct({}))).toBeUndefined();
  });

  it("asks for a contest (fork/workflows/RESEARCH.md) in a form, and takes only what its check does", async () => {
    Object.assign(globalThis, { ...Api, T3: Api });
    // By URL, as the server loads a workflow: these files have the globals above, and no types of their own here.
    const lib = new URL("../../../../fork/workflows/lib/", import.meta.url);
    const { ContestPayload } = (await import(new URL("research.ts", lib).href)) as {
      readonly ContestPayload: Schema.Codec<Readonly<Record<string, unknown>>>;
    };
    const { payloadProblems } = (await import(new URL("evidence.mjs", lib).href)) as {
      readonly payloadProblems: (payload: unknown) => ReadonlyArray<string>;
    };
    const fields = workflowFields(ContestPayload);
    expect(fields?.map(({ name, kind, required }) => [name, kind, required])).toEqual([
      ["project", "project", true],
      ["baseCommit", "text", true],
      ["task", "text", true],
      ["adapter", "choice", true],
      ["mode", "choice", true],
      ["policy", "choice", true],
      ["seed", "number", true],
      ["candidateCount", "number", true],
    ]);
    expect(fields?.every((field) => (field.description ?? "") !== "")).toBe(true);

    const asked = {
      project: "/fixture",
      baseCommit: "0123456789abcdef0123456789abcdef01234567",
      task: "Reduce query latency while preserving every ordered result.",
      adapter: "fixture-v1",
      mode: "fixture",
      policy: "pilot-v1",
      seed: 41,
      candidateCount: 2,
    };
    const refused = [
      { ...asked, command: "make" },
      { ...asked, project: "fixture" },
      { ...asked, project: "/fixture/../other" },
      { ...asked, baseCommit: "main" },
      { ...asked, task: " " },
      { ...asked, adapter: "another" },
      { ...asked, mode: "live" },
      { ...asked, policy: "lenient" },
      { ...asked, seed: 0.5 },
      { ...asked, candidateCount: 3 },
      { ...asked, seed: undefined },
    ];
    const taken = Schema.is(ContestPayload);
    expect([taken(asked), payloadProblems(asked)]).toEqual([true, []]);
    for (const each of refused) {
      expect([taken(each), payloadProblems(each).length > 0]).toEqual([false, true]);
    }
    const decoded = Schema.decodeExit(ContestPayload);
    expect(String(decoded({ ...asked, command: "make" }))).toContain("command isn't a field");
  });
});
