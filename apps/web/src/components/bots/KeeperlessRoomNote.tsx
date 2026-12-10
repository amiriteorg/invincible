/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */

/** In a keeper-less room's composer, in place of the model and runtime pickers: no agent answers there, its bots do. */
export function KeeperlessRoomNote() {
  return (
    <span className="truncate px-2 text-muted-foreground text-xs">
      Messages go to this room's bots
    </span>
  );
}
