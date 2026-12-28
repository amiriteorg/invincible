import { BotIcon } from "lucide-react";

import { BotAvatar } from "./BotAvatar";
import { useBotsServers } from "./useBotsServers";

/** The mark of the bot whose chat this is; a room, which is many bots', gets the plain one. */
export function BotChatMark({ threadId }: { readonly threadId: string }) {
  const { sections } = useBotsServers();
  const name = sections
    .flatMap(({ bots }) => bots)
    .find(({ chatThreadId }) => chatThreadId === threadId)?.name;
  return name === undefined ? <BotIcon /> : <BotAvatar name={name} size="sm" />;
}
