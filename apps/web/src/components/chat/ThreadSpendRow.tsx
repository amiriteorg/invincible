/* oxlint-disable t3code/no-untranslated-copy -- the fork's words, in English until it translates them (FORK.md) */
import { threadSpend } from "@t3tools/client-runtime/thread-spend";
import type { ThreadUsage } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { UsageRow } from "./ThreadDetailsUsage";

/** What a thread's turns have cost at API list prices, as the server priced them (`threads.getUsage`). */
export function ThreadSpendRow({ spend }: { readonly spend: ThreadUsage | null }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const spent = threadSpend(spend, locale);
  if (spend === null || spent === null) return null;
  const tokens = (count: number) => formatContextWindowTokens(count, locale);
  const details = [
    `${spend.turns.toLocaleString(locale)} turns · ${tokens(spend.inputTokens + spend.cachedInputTokens + spend.cacheCreationTokens)} in, ${tokens(spend.outputTokens)} out`,
    ...(spend.incompleteTurns > 0
      ? [`${spend.incompleteTurns.toLocaleString(locale)} turns reported their tokens only in part`]
      : []),
    ...(spend.unpricedTokens > 0
      ? [`${tokens(spend.unpricedTokens)} tokens have no known price`]
      : []),
  ];
  return (
    <UsageRow
      label={gt`Cost`}
      fill={null}
      tone={null}
      muted
      value={spent.estimate ? `~${spent.text}` : spent.text}
      description={details}
      tooltip={
        <>
          <span className="text-foreground">
            {spent.estimate
              ? `About ${spent.text} at API list prices`
              : `${spent.text} at API list prices`}
          </span>
          {details.map((line) => (
            <span key={line} className="text-muted-foreground">
              {line}
            </span>
          ))}
        </>
      }
    />
  );
}
