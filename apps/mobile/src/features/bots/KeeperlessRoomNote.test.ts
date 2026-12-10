import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));

import { keeperlessRoomCopy } from "./KeeperlessRoomNote";

describe("keeperlessRoomCopy", () => {
  it("gives a keeper-less room its bots' copy, and leaves every other thread its own", () => {
    expect(keeperlessRoomCopy(true)).toEqual({
      placeholder: "Message the room's bots",
      emptyTitle: "No messages yet",
      emptyDetail: "Messages here go to this room's bots.",
    });
    expect(keeperlessRoomCopy(false)).toBeUndefined();
    expect(keeperlessRoomCopy(undefined)).toBeUndefined();
  });
});
