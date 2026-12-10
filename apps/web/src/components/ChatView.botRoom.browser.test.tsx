import { createMemoryHistory } from "@tanstack/react-router";
import { ProviderInstanceId, ThreadId, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// Loading ChatView takes several seconds; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// Its own file: the app's shell subscription outlives a test, and it must list this thread.
it("a keeper-less room's composer says its messages go to the room's bots, with no model or runtime picker", async () => {
  const room = {
    ...threadWithHistory("bot-room:render", 1),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  };
  using _environment = installFakeEnvironment([room], {
    acceptCommands: true,
    settings: { workflowsEnabled: true },
  });
  using _bots = answerRpc(WS_METHODS.botsList, () =>
    Effect.succeed({
      project: "/workspace/render",
      projectTag: "project:render",
      workflowsEnabled: true,
      botWorkflowRegistered: true,
      roomWorkflowRegistered: true,
      room: { threadId: ThreadId.make(room.id), keeper: false },
      roomClaimedBy: null,
      day: "2026-12-10",
      bots: [],
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${room.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("Answer 0 for bot-room:render.")).toBeVisible();

  await expect.element(page.getByText("Messages go to this room's bots")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "GPT-5.4", exact: true }))
    .not.toBeInTheDocument();
});
