// What the research workflows (RESEARCH.md) take, as the schema their Start form is made from. It uses the globals a
// workflow file is handed, so only a workflow imports it; evidence.mjs holds the check itself, and the records.
import { Project } from "./crew.ts";
import { ADAPTERS, payloadProblems, POLICIES } from "./evidence.mjs";

const fields = Schema.Struct({
  project: Project.annotate({
    description: "The repository to improve, under one of the server's research roots.",
  }),
  baseCommit: Schema.String.annotate({
    description: "The full id of the commit both candidates start from.",
  }),
  task: Schema.String.annotate({ description: "What to improve, and what must stay as it is." }),
  adapter: Schema.Literals(Object.keys(ADAPTERS)).annotate({
    description: "The installed evaluator that checks and times the work.",
  }),
  mode: Schema.Literals(["fixture"]).annotate({
    description: "Where the candidates come from. Only prepared patches for now.",
  }),
  policy: Schema.Literals(Object.keys(POLICIES)).annotate({
    description: "The rules the contest is judged by.",
  }),
  seed: Schema.Int.annotate({
    description: "Sets the order the candidates are timed in, such as 41.",
  }),
  candidateCount: Schema.Int.annotate({ description: "How many candidates compete: 2." }),
});

/** A contest's request. A struct alone drops a value it doesn't know in silence; this refuses it, by name. */
export const ContestPayload = Schema.StructWithRest(fields, [
  Schema.Record(Schema.String, Schema.Unknown),
]).check(
  Schema.makeFilter((payload) => {
    const problems = payloadProblems(payload);
    return problems.length === 0 ? undefined : problems.join("; ");
  }),
);
