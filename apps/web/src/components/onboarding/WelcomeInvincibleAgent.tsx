/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md) */
// Invincible-Agent on the first-run page and first in Settings -> Agents, until it is added: one button installs it and
// asks for its API key. Otherwise it is one of forty names in the ACP Registry's list, where nobody would look for the
// app's own agent.
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { useState } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { isConfiguredAcpRegistryAgent } from "../settings/AddProviderInstanceDialog.logic";
import { ProviderWizardAuthenticationStep } from "../settings/ProviderWizardAuthenticationStep";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { WizardHeader, WizardPopup } from "../ui/wizard";
import { RowIcon } from "./WelcomeAgentSetup";

const AGENT_ID = "invincible-agent";
const NAME = "Invincible-Agent";
const DRIVER = ProviderDriverKind.make("acpRegistry");
// The one Add agent gives it.
const INSTANCE_ID = ProviderInstanceId.make("acpRegistry_invincible_agent");

export function WelcomeInvincibleAgent({
  environmentId,
  environmentLabel,
  instances,
  canSetUp,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly canSetUp: boolean;
  readonly onCreated: (instanceId: ProviderInstanceId) => void;
}) {
  const prepare = useAtomCommand(serverEnvironment.prepareAcpRegistryAgent, {
    reportFailure: false,
  });
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const setUp = async () => {
    setError(null);
    setInstalling(true);
    const prepared = await prepare({ environmentId, input: { agentId: AGENT_ID } });
    const result =
      prepared._tag === "Failure"
        ? prepared
        : await persistProviderInstance({
            operation: "create",
            instanceId: INSTANCE_ID,
            instance: {
              driver: DRIVER,
              enabled: true,
              displayName: NAME,
              config: { agentId: AGENT_ID, distribution: "auto" },
            },
          });
    setInstalling(false);
    if (result._tag === "Success") {
      setSigningIn(true);
      onCreated(INSTANCE_ID);
    } else if (!isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      setError(cause instanceof Error ? cause.message : `${NAME} could not be installed.`);
    }
  };

  if (signingIn) {
    return (
      <Dialog open onOpenChange={setSigningIn}>
        <WizardPopup size="wide">
          <WizardHeader
            title={`Sign in to ${NAME}`}
            description="Choose the service whose models it uses, and enter your API key for it."
          />
          <ProviderWizardAuthenticationStep
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={INSTANCE_ID}
            onFinish={() => setSigningIn(false)}
          />
        </WizardPopup>
      </Dialog>
    );
  }
  // Added, it is one of the page's own rows.
  if (isConfiguredAcpRegistryAgent(instances, AGENT_ID)) return null;
  return (
    <div className="flex min-h-10 items-center gap-3 py-1">
      <RowIcon>
        <ProviderInstanceIcon
          driverKind={DRIVER}
          displayName={NAME}
          acpRegistryAgentId={AGENT_ID}
          iconClassName="size-[18px]"
        />
      </RowIcon>
      <div className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{NAME}</span>
        <div
          role="status"
          className={
            error === null
              ? "text-xs leading-relaxed text-muted-foreground"
              : "text-xs leading-relaxed text-destructive"
          }
        >
          {error ?? (installing ? "Installing. This can take a minute." : "Uses your own API key")}
        </div>
      </div>
      <Button
        size="xs"
        variant="outline"
        aria-label={`Set up: ${NAME}`}
        disabled={!canSetUp || installing}
        onClick={() => void setUp()}
      >
        {installing ? "Installing…" : "Set up"}
      </Button>
    </div>
  );
}
