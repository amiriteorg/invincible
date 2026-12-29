import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { BotAvatar } from "./BotAvatar";
import { useChatBot } from "./useChatBot";

/** The mark of the bot whose chat this is, over what its empty chat says. */
export function BotChatMark(props: Pick<EnvironmentThreadShell, "environmentId" | "id">) {
  const bot = useChatBot(props);
  return bot === undefined ? null : <BotAvatar name={bot.name} size={56} />;
}
