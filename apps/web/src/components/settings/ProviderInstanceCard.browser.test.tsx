import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ProviderInstanceCard } from "./ProviderInstanceCard";
import { providerClients } from "./providerDriverMeta";

describe("ProviderInstanceCard release version", () => {
  const acpRegistry = ProviderDriverKind.make("acpRegistry");
  const card = (provider: ServerProvider, onRunReleaseVersion: () => void) => (
    <ProviderInstanceCard
      instanceId={ProviderInstanceId.make("invincible")}
      instance={{ driver: acpRegistry, enabled: true }}
      driverOption={providerClients.get(acpRegistry)}
      liveProvider={provider}
      mode="editor"
      onUpdate={async () => true}
      hiddenModels={[]}
      favoriteModels={[]}
      modelOrder={[]}
      onHiddenModelsChange={() => {}}
      onFavoriteModelsChange={() => {}}
      onToggleFavorite={() => {}}
      onModelOrderChange={() => {}}
      onRunReleaseVersion={onRunReleaseVersion}
    />
  );
  const running = (releaseVersion?: string): ServerProvider => ({
    instanceId: ProviderInstanceId.make("invincible"),
    driver: acpRegistry,
    enabled: true,
    installed: true,
    version: "0.3.0",
    status: "ready",
    auth: { status: "unknown" },
    checkedAt: "2026-12-08T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: "current",
      currentVersion: "0.3.0",
      latestVersion: "0.3.0",
      updateCommand: null,
      canUpdate: true,
      checkedAt: "2026-12-08T00:00:00.000Z",
      message: null,
      ...(releaseVersion ? { releaseVersion } : {}),
    },
  });

  it("goes back to the release's version while the agent runs another", async () => {
    const onRunReleaseVersion = vi.fn();
    await using screen = await render(card(running("0.2.0"), onRunReleaseVersion));
    await userEvent.click(
      screen.getByRole("button", { name: "Back to the release's version (v0.2.0)" }),
    );
    expect(onRunReleaseVersion).toHaveBeenCalledOnce();

    await screen.rerender(card(running(), onRunReleaseVersion));
    await expect
      .element(screen.getByRole("button", { name: /Back to the release's version/u }))
      .not.toBeInTheDocument();
  });
});
