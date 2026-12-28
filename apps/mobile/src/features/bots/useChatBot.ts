import { isBotChatThreadId } from "@t3tools/client-runtime/bot-room";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

/** The bot whose own chat a thread is; undefined for every other thread. */
export function useChatBot({
  environmentId,
  id,
}: Pick<EnvironmentThreadShell, "environmentId" | "id">) {
  const overview = useEnvironmentQuery(
    isBotChatThreadId(id) ? serverEnvironment.botsOverview({ environmentId, input: {} }) : null,
  );
  return overview.data?.projects
    .flatMap(({ bots }) => bots)
    .find(({ chatThreadId }) => chatThreadId === id);
}
