// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - one line to a Unix socket and one back.
/**
 * Asks the one program on this machine that has the owner's Apple key (fork/push/sender.ts) to send. This server has no key
 * and speaks to no host of Apple's. Push is on only where the zone names that program's socket (`T3CODE_PUSH_SOCKET`, which
 * a built server reads as `INVAPP_PUSH_SOCKET`); there is no default, so no other program's socket is ever used.
 */
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

/** A workflow's question, as the program takes it: it makes the words, the payload and the link to the run. */
export interface PushQuestion {
  readonly kind: "question";
  readonly token: string;
  readonly host: "production" | "sandbox";
  readonly environment: string;
  readonly run: string;
  readonly title?: string;
  readonly collapse?: string;
}
export type PushOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly gone: boolean; readonly why: string };
/** Whether the program sends questions: one from before them refuses one. "unknown" until it answers. */
export type PushTakes = "question" | "no question" | "unknown";

/** The one app that program sends to. */
export const PUSH_TOPIC = "sh.invincible.bot";

const ANSWER_MS = 15_000;
const ANSWER_BYTES = 4_096;

/** The zone's own socket, or null: push is off. */
export const pushSocket = Effect.map(HostProcess.Environment, (env) => {
  const named = env.T3CODE_PUSH_SOCKET?.trim();
  return named === undefined || named === "" ? null : named;
});

/** There, a socket, and this server's to write to. */
export function pushSocketIsHere(socket: string | null): boolean {
  if (socket === null) return false;
  try {
    NodeFS.accessSync(socket, NodeFS.constants.W_OK);
    return NodeFS.statSync(socket).isSocket();
  } catch {
    return false;
  }
}

/** One line to the program and its one line back: what it said, or why nothing was. Never throws. */
function exchange(
  socket: string,
  line: string,
): Promise<{ readonly said: Record<string, unknown> } | { readonly failed: string }> {
  const { promise, resolve } = Promise.withResolvers<
    { readonly said: Record<string, unknown> } | { readonly failed: string }
  >();
  const failed = (why: string) => resolve({ failed: why });
  const connection = NodeNet.connect({ path: socket });
  const timer = setTimeout(() => {
    failed("no answer");
    connection.destroy();
  }, ANSWER_MS);
  let text = "";
  connection.setEncoding("utf8");
  connection.on("connect", () => connection.write(`${line}\n`));
  connection.on("data", (chunk: string) => {
    text = (text + chunk).slice(0, ANSWER_BYTES);
  });
  connection.on("error", () => failed("no push program"));
  connection.on("close", () => {
    clearTimeout(timer);
    try {
      const said: unknown = JSON.parse(text);
      if (typeof said === "object" && said !== null)
        return resolve({ said: said as Record<string, unknown> });
      failed("no answer");
    } catch {
      failed("no answer");
    }
  });
  return promise;
}

/** Never throws: what isn't sent is said why. */
export async function askToSend(socket: string, message: PushQuestion): Promise<PushOutcome> {
  const answer = await exchange(socket, JSON.stringify(message));
  if ("failed" in answer) return { ok: false, gone: false, why: answer.failed };
  const { said } = answer;
  if (said.ok === true) return { ok: true };
  return {
    ok: false,
    gone: said.gone === true,
    why: typeof said.why === "string" ? said.why.slice(0, 80) : "no answer",
  };
}

/** Whether the program sends questions, asked once; one that can't be reached is asked again later. Never throws. */
export async function askWhatItTakes(socket: string): Promise<PushTakes> {
  const answer = await exchange(socket, JSON.stringify({ kind: "takes" }));
  if ("failed" in answer) return "unknown";
  const takes = answer.said.ok === true ? answer.said.takes : undefined;
  return typeof takes === "object" &&
    takes !== null &&
    (takes as { question?: unknown }).question === true
    ? "question"
    : "no question";
}
