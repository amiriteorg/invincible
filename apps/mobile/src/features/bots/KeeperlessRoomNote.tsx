/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { AppText as Text } from "../../components/ui/AppText";

/** In a keeper-less room's composer, in place of the model control: no agent answers there, its bots do. */
export function KeeperlessRoomNote() {
  return (
    <Text className="shrink px-2 text-xs text-foreground-muted" numberOfLines={1}>
      Messages go to this room's bots
    </Text>
  );
}
