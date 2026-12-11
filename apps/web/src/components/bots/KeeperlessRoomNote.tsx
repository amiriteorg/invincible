import { msg, T } from "gt-react";

/** In a keeper-less room's composer, in place of the model and runtime pickers: no agent answers there, its bots do. */
export function KeeperlessRoomNote() {
  return (
    <span className="truncate px-2 text-muted-foreground text-xs">
      <T>Messages go to this room's bots</T>
    </span>
  );
}

/** A keeper-less room's composer placeholder; its send takes text only, so no @ files, $ skills or / commands. */
export const KEEPERLESS_ROOM_PLACEHOLDER = msg("Message the room's bots");

/** A keeper-less room's empty timeline. */
export function KeeperlessRoomEmpty() {
  return <T>Messages here go to this room's bots.</T>;
}
