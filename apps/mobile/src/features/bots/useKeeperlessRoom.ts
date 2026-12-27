/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { resolveKeeperlessRoomRoute } from "@t3tools/client-runtime/bot-room";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadSelection } from "../../state/use-thread-selection";
import { keeperlessRoomProject, type RoomSendResult } from "./roomSend";

/** What the thread composer needs to send a keeper-less room's messages to its bots. */
export interface KeeperlessRoom {
  /** The room's project root when the open thread is a keeper-less room; null for an ordinary send. */
  readonly projectRoot: string | null;
  /** The `bots.list` lookup failed, so the next send should retry it. */
  readonly lookupFailed: boolean;
  readonly refresh: () => void;
  readonly send: (project: string, text: string, idempotencyKey: string) => Promise<RoomSendResult>;
}

/**
 * The open thread's keeper-less room, if it is one: `bots.list` says so. Until it loads the composer sends as usual, the
 * server refuses the turn, and the outbox reroutes it to `bots.send` (outboxReroute), as web does. Kept out of the
 * composer state hook so that hook doesn't load the server RPC module (and Expo's runtime) in its unit tests.
 */
export function useKeeperlessRoom(): KeeperlessRoom {
  const { selectedThread, selectedEnvironmentRuntime } = useThreadSelection();
  const project = useProject(
    selectedThread
      ? { environmentId: selectedThread.environmentId, projectId: selectedThread.projectId }
      : null,
  );
  const lookup =
    selectedThread &&
    project !== null &&
    selectedEnvironmentRuntime?.serverConfig?.settings.workflowsEnabled === true
      ? serverEnvironment.botsList({
          environmentId: selectedThread.environmentId,
          input: { project: project.workspaceRoot },
        })
      : null;
  const bots = useEnvironmentQuery(lookup);
  const route = resolveKeeperlessRoomRoute({
    lookupActive: lookup !== null,
    threadId: selectedThread?.id,
    data: bots.data,
  });
  const sendBotMessage = useAtomCommand(serverEnvironment.sendBotMessage, { reportFailure: false });
  return {
    projectRoot: keeperlessRoomProject(route, project),
    lookupFailed: lookup !== null && bots.error !== null,
    refresh: bots.refresh,
    send: async (projectRoot, text, idempotencyKey) => {
      if (!selectedThread) return { ok: false, error: "No thread is open." };
      const result = await sendBotMessage({
        environmentId: selectedThread.environmentId,
        input: { project: projectRoot, text, idempotencyKey },
      });
      if (AsyncResult.isFailure(result)) {
        const error = squashAtomCommandFailure(result);
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      return {
        ok: true,
        runId: result.value.runId,
        ...(result.value.posted === false && result.value.postError !== undefined
          ? { postError: result.value.postError }
          : {}),
      };
    },
  };
}
