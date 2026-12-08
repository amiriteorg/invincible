#!/usr/bin/env node
// The team benchmark's dry run's agent (fork/baseline/fresh-trial.sh): ACP on stdio, as a fresh zone's provider instance
// invincible-dry-run starts it. It spends nothing and changes nothing: each prompt gets one line and end_turn, no tool
// call, no result submitted. The team workflow, the runner's looks, its check, records and report run as for a real run.
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

function answer(message) {
  const params = message.params ?? {};
  switch (message.method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: false, audio: false, embeddedContext: true },
        },
        authMethods: [],
        agentInfo: { name: "invz-dry-run", version: "1" },
      };
    case "session/new":
    case "session/load":
      return {
        ...(message.method === "session/new" ? { sessionId: NodeCrypto.randomUUID() } : {}),
        models: {
          currentModelId: "dry-run",
          availableModels: [{ modelId: "dry-run", name: "Dry run" }],
        },
      };
    case "session/prompt":
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: "A dry run of the team benchmark: nothing done, nothing spent.",
            },
          },
        },
      });
      return { stopReason: "end_turn" };
    case "session/set_model":
    case "session/set_mode":
    case "session/close":
    case "authenticate":
      return {};
    default:
      throw Object.assign(new Error(`Method not found: ${message.method}`), { code: -32601 });
  }
}

NodeReadline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  // A notification (session/cancel among them) or a reply: nothing to answer, nothing running to stop.
  if (typeof message?.method !== "string" || message.id === undefined || message.id === null)
    return;
  try {
    send({ id: message.id, result: answer(message) });
  } catch (error) {
    send({ id: message.id, error: { code: error.code ?? -32603, message: error.message } });
  }
});
