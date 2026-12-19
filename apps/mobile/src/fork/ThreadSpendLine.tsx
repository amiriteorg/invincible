/* oxlint-disable t3code/no-untranslated-copy -- the fork's words, in English until it translates them (FORK.md) */
import { threadSpend } from "@t3tools/client-runtime/thread-spend";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { AppText as Text } from "../components/ui/AppText";
import { useFormattingLocale } from "../i18n/formattingLocale";
import { orchestrationEnvironment } from "../state/orchestration";
import { useEnvironmentQuery } from "../state/query";

/** What a thread's turns have cost at API list prices, as the server priced them (`threads.getUsage`). */
export function ThreadSpendLine({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const locale = useFormattingLocale();
  const spend = useEnvironmentQuery(
    orchestrationEnvironment.threadUsage({ environmentId, input: { threadId } }),
  ).data;
  const spent = threadSpend(spend, locale);
  if (spend === null || spent === null) return null;
  const turns = `${spend.turns.toLocaleString(locale)} ${spend.turns === 1 ? "turn" : "turns"}`;
  return (
    <Text className="border-t border-border-subtle px-4 py-3 text-xs text-foreground-muted">
      {spent.estimate
        ? `This thread: about ${spent.text} at API list prices over ${turns}`
        : `This thread: ${spent.text} at API list prices over ${turns}`}
    </Text>
  );
}
