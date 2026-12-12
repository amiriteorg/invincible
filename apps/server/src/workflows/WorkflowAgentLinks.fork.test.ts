// An agent step's `mcpServers` (fork/botTools.ts) sets a thread's tools on this machine. A thread on a linked machine
// can't be told them, so it isn't started there: started anyway, it would get every server that machine has.
import { EnvironmentId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as WorkflowAgentLinks from "./WorkflowAgentLinks.ts";

it.effect(
  "a launch naming its MCP servers is refused on a linked machine, and nothing starts there",
  () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const layer = Layer.merge(
        Layer.succeed(
          PeerMcpClient.PeerMcpClient,
          PeerMcpClient.PeerMcpClient.of({
            call: (input) => Effect.sync(() => void calls.push(input.tool)) as never,
          }),
        ),
        Layer.mock(PeerLinks.PeerLinks)({ enabled: Effect.succeed(true) }),
      );
      const refused = yield* Effect.provide(
        Effect.flatMap(WorkflowAgentLinks.make, (links) =>
          links
            .start(
              {
                key: "run-1/thread/0",
                origin: { runId: "run-1", workflow: "bot", step: "thread" },
                title: "@docs: audit",
                prompt: "Open.",
                outputSchema: undefined,
                model: undefined,
                project: "/work/app",
                environment: "env-b",
                thread: undefined,
                launch: { mcpServers: ["github"] },
              },
              "env-b",
              "workflow:k",
              EnvironmentId.make("env-a"),
            )
            .pipe(Effect.flip),
        ),
        layer,
      );
      assert.include(refused.reason, "mcpServers");
      assert.deepStrictEqual(calls, []);
    }),
);
