/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */

/** In a keeper-less room's composer, in place of the model and runtime pickers: no agent answers there, its bots do. */
export function KeeperlessRoomNote() {
  return (
    <span className="truncate px-2 text-muted-foreground text-xs">
      Messages go to this room's bots
    </span>
  );
}

/** A keeper-less room's composer placeholder; its send takes text only, so no @ files, $ skills or / commands. */
export const KEEPERLESS_ROOM_PLACEHOLDER = "Message the room's bots";

/** A keeper-less room's empty timeline. */
export const KEEPERLESS_ROOM_EMPTY = "Messages here go to this room's bots.";
