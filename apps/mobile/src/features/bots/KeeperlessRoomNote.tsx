/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { AppText as Text } from "../../components/ui/AppText";

/** In a keeper-less room's composer, in place of the model control: no agent answers there, its bots do. */
export function KeeperlessRoomNote() {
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
