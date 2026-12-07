import { describe, expect, it } from "vite-plus/test";

import { extractAgentNotificationDeepLink } from "../features/agent-awareness/notificationPayload";

const tapped = (deepLink: unknown) =>
  extractAgentNotificationDeepLink({
    notification: { request: { identifier: "n", content: { data: { deepLink } } } },
  });

describe("a question's notification", () => {
  it("opens its run, where it is answered", () => {
    expect(tapped("/workflows/env/2421476cbdeb84a8c0a2562e1be9f643")).toBe(
      "/workflows/env/2421476cbdeb84a8c0a2562e1be9f643",
    );
    expect(tapped("/workflows/e%2Fnv/r%3Fun")).toBe("/workflows/e%2Fnv/r%3Fun");
    expect(tapped("/threads/env/thread")).toBe("/threads/env/thread");
  });

  it("opens nothing for a link that is no run's", () => {
    for (const link of [
      "/workflows/env",
      "/workflows/env/run/steps",
      "/workflows//run",
      "/workflows/env/",
      "/workflows/env/run?x=1",
      "/workflows/env/run#x",
      "//workflows/env/run",
      " /workflows/env/run",
      "/workflows/env/%E0%A4%A",
      "https://example.com/workflows/env/run",
    ])
      expect(tapped(link), link).toBeNull();
  });
});
