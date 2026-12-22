import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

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
});
