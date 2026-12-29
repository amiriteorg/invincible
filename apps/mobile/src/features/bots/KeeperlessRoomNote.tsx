/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { botChatCopy } from "@t3tools/client-runtime/bot-sides";
import { useWindowDimensions } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";

/**
 * Whether the note fits beside the composer's placeholder. Below 400pt both truncated ("Message the ro…", "To this
 * room'…"); there the placeholder and the empty state already say where messages go.
 */
export function keeperlessRoomNoteFits(windowWidth: number): boolean {
  return windowWidth >= 400;
}

/** In a keeper-less room's composer, in place of the model control: no agent answers there, its bots do. */
export function KeeperlessRoomNote() {
  const { width } = useWindowDimensions();
  if (!keeperlessRoomNoteFits(width)) return null;
  return (
    <Text className="shrink px-2 text-xs text-foreground-muted" numberOfLines={1}>
      To this room's bots
    </Text>
  );
}

/** The copy a keeper-less room shows in place of a thread's; undefined for every other thread. */
export function keeperlessRoomCopy(keeperlessRoom: boolean | undefined) {
  return keeperlessRoom === true
    ? {
        // Its send takes text only, and no agent answers there.
        // Short enough for the compact row beside the note, which already names the bots.
        placeholder: "Message the room",
        emptyTitle: "No messages yet",
        emptyDetail: "Messages here go to this room's bots.",
      }
    : undefined;
}

/** The same for either kind of bot thread: a room, or one bot's own chat. */
export const botThreadCopy = (thread: {
  readonly keeperlessRoom: boolean | undefined;
  readonly threadId: string;
  readonly title: string;
}) => keeperlessRoomCopy(thread.keeperlessRoom) ?? botChatCopy(thread.threadId, thread.title);
