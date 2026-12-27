import { runSpend } from "@t3tools/client-runtime/thread-spend";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { AppText as Text } from "../components/ui/AppText";
import { useFormattingLocale } from "../i18n/formattingLocale";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";

/** Under a run's title: what its agent steps have cost at API list prices (`workflows.getSpend`). */
export function WorkflowRunSpendLine({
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
  return (
    <Text className="text-xs text-foreground-muted">
      {spent.unread === null ? spent.summary : `${spent.summary}. ${spent.unread}.`}
    </Text>
  );
}
