import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("react-native", () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }));

import { keeperlessRoomCopy, keeperlessRoomNoteFits } from "./KeeperlessRoomNote";

describe("keeperlessRoomCopy", () => {
  it("gives a keeper-less room its bots' copy, and leaves every other thread its own", () => {
    expect(keeperlessRoomCopy(true)).toEqual({
      placeholder: "Message the room",
      emptyTitle: "No messages yet",
      emptyDetail: "Messages here go to this room's bots.",
    });
    expect(keeperlessRoomCopy(false)).toBeUndefined();
    expect(keeperlessRoomCopy(undefined)).toBeUndefined();
  });
});

describe("keeperlessRoomNoteFits", () => {
  it("leaves the composer's row to the placeholder below 400pt, where both would truncate", () => {
    expect(keeperlessRoomNoteFits(402)).toBe(true);
    expect(keeperlessRoomNoteFits(400)).toBe(true);
    expect(keeperlessRoomNoteFits(375)).toBe(false);
    expect(keeperlessRoomNoteFits(320)).toBe(false);
  });
});
