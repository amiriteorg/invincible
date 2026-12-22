// One question, several agents (CREW.md): each answers alone, then sees the others' answers and holds or changes its
// own, and one that took no part decides. It changes nothing in the repository.
//   invapp workflow start debate --key <key> --input '{"project":"/…","question":"…","seats":[{"role":"…","model":{…}}]}'
import * as NodePath from "node:path";

import {
  Confidence,
  Lines,
  makeTree,
  Model,
  Project,
  putBack,
  seatIn,
  Text,
  tidyUp,
} from "./lib/crew.ts";
import {
  debateTitle,
  judgeBrief,
  openingBrief,
  rebuttalBrief,
  seatsOf,
  settled,
} from "./lib/debate.mjs";
import { branchName } from "./lib/loop.mjs";

const { workflow, agent, stop, title } = T3;

const Seat = Schema.Struct({
  /** Who it speaks as, such as "Security lead". */
  role: Text,
  /** What it cares about, in a sentence. */
  view: Schema.optional(Text),
  /** Its agent; the project's default when left out. Seats of several vendors disagree more usefully. */
  model: Schema.optional(Model),
});

// Each description is what the Start run form says under the field.
const DebatePayload = Schema.Struct({
  project: Project.annotate({
    description: "The repository the question is about. Its remote is origin.",
  }),
  question: Text.annotate({ description: "What to decide." }),
  seats: Schema.optional(
    Schema.Array(Seat).check(Schema.isMinLength(2), Schema.isMaxLength(6)).annotate({
      description:
        'Who argues, 2 to 6, such as [{"role": "Security lead"}, {"role": "Support lead"}]. A builder, a skeptic and a user by default.',
    }),
  ),
  rounds: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThan(4),
    ).annotate({
      description:
        "The most rounds of answers to each other, 0 to 3. 2 by default, fewer when nobody changes their mind.",
    }),
  ),
  judge: Schema.optional(Model.annotate({ description: "Writes the decision." })),
  base: Schema.optional(
    Schema.String.annotate({ description: "The branch to read. main by default." }),
  ),
});

const OPINION = {
  position: Text,
  reasons: Lines,
  evidence: Lines,
  risks: Lines,
  confidence: Confidence,
};
const Opinion = Schema.Struct(OPINION);
const Rebuttal = Schema.Struct({ ...OPINION, changed: Schema.Boolean, answer: Schema.String });

const Decision = Schema.Struct({
  decision: Text,
  why: Schema.String,
  dissent: Schema.String,
  changesIf: Schema.String,
  next: Lines,
  confidence: Confidence,
});

const DebateResult = Schema.Struct({
  ...Decision.fields,
  /** Where each seat ended up. */
  seats: Schema.Array(
    Schema.Struct({ role: Schema.String, position: Schema.String, confidence: Confidence }),
  ),
  /** The rounds of answers to each other there were. */
  rounds: Schema.Number,
  /** Seats that couldn't take part, and why. */
  absent: Lines,
});

const HOME = NodePath.join(import.meta.dirname, "..");
const treeOf = (payload: typeof DebatePayload.Type, runId: string) => ({
  project: payload.project,
  path: NodePath.join(HOME, "debate", runId),
  branch: branchName("debate", runId),
  base: payload.base ?? "main",
});

export default workflow(
  "debate",
  {
    version: 1,
    payload: DebatePayload,
    returns: DebateResult,
    onEnd: (payload, end) => tidyUp(treeOf(payload, end.id), end.outcome),
  },
  Effect.fn(function* (payload, run) {
    yield* title(debateTitle(payload.question));
    const { question } = payload;
    const tree = treeOf(payload, run.id);
    const start = yield* makeTree(tree);
    const seats: ReadonlyArray<typeof Seat.Type> = seatsOf(payload.seats);

    const opened = yield* Effect.all(
      seats.map((seat, index) =>
        agent.try(`seat/${index + 1}`, {
          ...seatIn(tree, seat.role, seat.model),
          brief: openingBrief({ question, seat, seats: seats.length }),
          returns: Opinion,
          timeout: "1 hour",
        }),
      ),
      { concurrency: "unbounded" },
    );
    yield* putBack("opening/tree", tree, start);
    const absent: Array<string> = [];
    let table: ReadonlyArray<
      typeof Opinion.Type & {
        readonly seat: number;
        readonly role: string;
        readonly thread: { readonly threadId: string; readonly environment?: string | undefined };
        readonly changed?: boolean;
      }
    > = opened.flatMap((ended, index) => {
      const { role } = seats[index]!;
      if (ended.outcome === "failed") {
        absent.push(`${role}: ${ended.reason}`);
        return [];
      }
      return [{ ...ended.value, seat: index + 1, role, thread: ended.thread }];
    });
    if (table.length < 2) return yield* stop(`fewer than two seats answered: ${absent.join("; ")}`);

    let rounds = 0;
    while (rounds < (payload.rounds ?? 2)) {
      rounds += 1;
      const round = rounds;
      const before = table;
      const answered = yield* Effect.all(
        before.map((one) =>
          agent.try(`seat/${one.seat}/round/${round}`, {
            thread: one.thread,
            brief: rebuttalBrief({ others: before.filter((other) => other !== one) }),
            returns: Rebuttal,
            timeout: "1 hour",
          }),
        ),
        { concurrency: "unbounded" },
      );
      yield* putBack(`round/${round}/tree`, tree, start);
      // One that can't answer keeps the position it had.
      table = before.map((one, index) => {
        const ended = answered[index]!;
        return ended.outcome === "failed" ? { ...one, changed: false } : { ...one, ...ended.value };
      });
      if (settled(table)) break;
    }

    const { value } = yield* agent("judge", {
      ...seatIn(tree, "Judge", payload.judge),
      brief: judgeBrief({ question, opinions: table }),
      returns: Decision,
      timeout: "1 hour",
    });
    yield* putBack("judge/tree", tree, start);
    return {
      ...value,
      seats: table.map(({ role, position, confidence }) => ({ role, position, confidence })),
      rounds,
      absent,
    };
  }),
);
