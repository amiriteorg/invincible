// A receipt: what was seen of one attempt at one step of a run, in the same words whichever machine did it
// (fork/adr/0012). What nobody saw is null, and a step whose end nobody saw is `unknown`, never `completed`.
import { FIELDS } from "../workflows/lib/evidence.mjs";

const { matching, oneOf, record, whole } = FIELDS;
const orNull = (check) => (value, at) => (value === null ? [] : check(value, at));

export const RECEIPT_FORMAT = "invincible-fleet/receipt@1";
export const COMMIT = matching(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u, "a full commit id");
export const DIGEST = matching(/^sha256:[0-9a-f]{64}$/u, "a sha256 digest");
/** A repository as its forge names it, never an address or a folder. */
export const REPOSITORY = matching(
  /^[A-Za-z0-9][\w-]{0,99}\/(?!\.{1,2}$)[\w.-]{1,100}$/u,
  "a repository as owner/name",
);
const NAME = matching(/^[A-Za-z0-9][\w.-]{0,127}$/u, "an id of letters, digits, ., - and _");
const STEP = matching(/^[A-Za-z0-9][\w.-]*(?:\/[A-Za-z0-9][\w.-]*){0,7}$/u, "a step's name");

const FIELD = {
  format: oneOf([RECEIPT_FORMAT]),
  // What it is worth: made up for a test, read back from an old run, seen in a run, or done again apart from its maker.
  evidence: oneOf(["fixture", "replay", "run", "checked"]),
  runId: NAME,
  stepId: STEP,
  attempt: whole(1, 1000),
  planDigest: orNull(DIGEST),
  repositoryId: orNull(REPOSITORY),
  baseSha: orNull(COMMIT),
  candidateSha: orNull(COMMIT),
  machineId: orNull(NAME),
  toolchainDigest: orNull(DIGEST),
  // Whose clock the three times are by. Two machines' clocks differ, so times by different clocks aren't subtracted.
  clock: oneOf(["coordinator", "machine"]),
  queuedAt: orNull(whole()),
  startedAt: orNull(whole()),
  finishedAt: orNull(whole()),
  outcome: oneOf(["queued", "running", "completed", "failed", "cancelled", "unknown"]),
  // A code, never a message: a message can hold a path, a name or what a command printed.
  reason: orNull(matching(/^[a-z][a-z0-9-]{0,63}$/u, "a reason's code")),
  cacheStatus: orNull(oneOf(["cold", "warm", "off"])),
  artifactDigest: orNull(DIGEST),
  spendStatus: orNull(oneOf(["none", "known", "partial"])),
};
const RECEIPT = record(FIELD);

/** A problem fit to print: a field's name is whatever a file says, so what nobody could see in it is spelled out. */
export const onOneLine = (problem) => {
  const line = problem.replaceAll(
    /(?! )[\p{C}\p{Z}\p{DI}]/gu,
    (one) => `\\u{${one.codePointAt(0).toString(16)}}`,
  );
  // What is wrong stands at the end, after the name.
  return line.length > 300 ? `${line.slice(0, 200)}...${line.slice(-90)}` : line;
};

/** What is wrong with a receipt, a line each; none for one that can be kept. */
export function receiptProblems(receipt) {
  const problems = RECEIPT(receipt, "").map(onOneLine);
  if (problems.length > 0) return problems;
  const { outcome, queuedAt, startedAt, finishedAt, reason, artifactDigest, cacheStatus } = receipt;
  const seen = [queuedAt, startedAt, finishedAt].filter((at) => at !== null);
  const say = (bad, line) => (bad ? [line] : []);
  return [
    ...say(
      seen.some((at, index) => index > 0 && at < seen[index - 1]),
      "its times aren't in order",
    ),
    ...say(
      (outcome === "completed" || outcome === "failed") && finishedAt === null,
      `it is ${outcome} but has no finishedAt`,
    ),
    ...say(
      ["queued", "running", "unknown"].includes(outcome) && finishedAt !== null,
      `it is ${outcome} but has a finishedAt`,
    ),
    ...say(outcome === "queued" && startedAt !== null, "it is queued but has a startedAt"),
    ...say(
      outcome === "queued" && (artifactDigest !== null || cacheStatus !== null),
      "it is queued but says what it made or used",
    ),
    ...say(
      outcome === "cancelled" && startedAt !== null && finishedAt === null,
      "it is cancelled but has no finishedAt, so nobody saw it end",
    ),
    ...say(outcome === "completed" && reason !== null, "it is completed but gives a reason"),
    ...say(outcome === "running" && startedAt === null, "it is running but has no startedAt"),
    ...say(
      ["failed", "cancelled", "unknown"].includes(outcome) && reason === null,
      `it is ${outcome} but gives no reason`,
    ),
  ];
}

/** Which attempt a receipt is about: two with the same key are about the same one. */
export const receiptKey = ({ runId, stepId, attempt }) => JSON.stringify([runId, stepId, attempt]);
