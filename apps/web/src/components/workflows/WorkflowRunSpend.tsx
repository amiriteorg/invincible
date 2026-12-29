import { runSpend } from "@t3tools/client-runtime/thread-spend";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** In a run's header line: what its agent steps have cost at API list prices (`workflows.getSpend`). */
export function WorkflowRunSpend({
  environmentId,
  runId,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}) {
  const locale = useFormattingLocale();
  const spend = useEnvironmentQuery(
    serverEnvironment.workflowRunSpend({ environmentId, input: { runId } }),
  ).data;
  const spent = runSpend(spend, locale);
  if (spent === null) return null;
  const about = spent.unread === null ? spent.summary : `${spent.summary}. ${spent.unread}.`;
  return (
    <>
      <span aria-hidden>·</span>
      <Tooltip>
        <TooltipTrigger render={<span tabIndex={0} aria-label={`cost: ${about}`} />}>
          cost {spent.estimate ? "~" : ""}
          {spent.text}
        </TooltipTrigger>
        <TooltipPopup>{about}</TooltipPopup>
      </Tooltip>
    </>
  );
}
