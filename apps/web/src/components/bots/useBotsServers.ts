import { useAtomValue } from "@effect/atom-react";
import { botSections, botsOverviewUnsupported } from "@t3tools/client-runtime/bot-sides";
import { useMessages } from "gt-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { useEnvironments } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useBotsEnvironmentIds } from "./botsEnvironments";

/** Every connected server's bots, for the Bots sidebar and its first page. */
export function useBotsServers() {
  const m = useMessages();
  const ids = useBotsEnvironmentIds();
  const { environments, isReady } = useEnvironments();
  const idsKey = JSON.stringify(ids);
  const overviews = useAtomValue(serverEnvironment.botsOverviewAcross(idsKey));
  const live = useAtomValue(serverEnvironment.workflowsLiveAcross(idsKey));
  const servers = ids.map((environmentId) => {
    const result = overviews.find((entry) => entry.environmentId === environmentId)?.result;
    const runs = live.find((entry) => entry.environmentId === environmentId)?.result;
    const error = result?._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null;
    const snapshot =
      runs === undefined ? undefined : Option.getOrUndefined(AsyncResult.value(runs));
    return {
      environmentId,
      label:
        environments.find((known) => known.environmentId === environmentId)?.label ?? environmentId,
      overview: result === undefined ? null : Option.getOrNull(AsyncResult.value(result)),
      error,
      /** The server predates this list: its bots are reached by project until it is updated. */
      outdated: error !== null && botsOverviewUnsupported(error),
      questions: snapshot?.questions ?? [],
    };
  });
  return {
    servers,
    sections: botSections(
      servers.flatMap(({ overview, ...server }) =>
        overview === null ? [] : [{ ...server, overview }],
      ),
    ),
    loading:
      !isReady ||
      environments.some(
        ({ environmentId, connection: { phase } }) =>
          phase === "connecting" ||
          phase === "reconnecting" ||
          (phase === "connected" && !ids.includes(environmentId)),
      ) ||
      servers.some(({ overview, error }) => overview === null && error === null),
  };
}
