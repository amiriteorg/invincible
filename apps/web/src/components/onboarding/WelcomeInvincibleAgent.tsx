/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md) */
// Invincible-Agent's set-up, first on the first-run page, and first in Settings -> Agents for a server it was removed
// from: one button installs it and asks for its API key. Set up, it is the row the page gives it.
import { INVINCIBLE_AGENT_ID } from "@t3tools/client-runtime/invincible-agent";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { type ReactNode, useState } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import type { welcomeAgentState } from "../../onboarding/welcomePage.logic";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderWizardAuthenticationStep } from "../settings/ProviderWizardAuthenticationStep";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { WizardHeader, WizardPopup } from "../ui/wizard";
import { RowIcon } from "./WelcomeAgentSetup";

const NAME = "Invincible-Agent";
const DRIVER = ProviderDriverKind.make("acpRegistry");
// The one Add agent gives it.
const NEW_INSTANCE_ID = ProviderInstanceId.make("acpRegistry_invincible_agent");

/** Its state on the first-run page: an ACP agent not installed yet reports the fields of one still being checked. */
export function invincibleAgentState(
  provider: ServerProvider,
  state: ReturnType<typeof welcomeAgentState>,
) {
  if (state === "disabled") return state;
  if (state === "signIn" || (!provider.installed && provider.setup?.canInstall)) return "setUp";
  if (provider.installed) return state;
  return provider.status === "error" ? "attention" : "checking";
}

export function WelcomeInvincibleAgent({
  environmentId,
  environmentLabel,
  instanceId,
  needsSetUp,
  primary = false,
  canSetUp,
  onSetUp,
  children = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  /** The server's own, which it adds at its first start; absent once its owner removes it. */
  readonly instanceId: ProviderInstanceId | undefined;
  readonly needsSetUp: boolean;
  readonly primary?: boolean;
  readonly canSetUp: boolean;
  /** Has the agent checked again. The sign-in waits for it: it offers Install until the server lists it as installed. */
  readonly onSetUp: (instanceId: ProviderInstanceId) => unknown;
  /** Its row once it needs no set-up. */
  readonly children?: ReactNode;
}) {
  const prepare = useAtomCommand(serverEnvironment.prepareAcpRegistryAgent, {
    reportFailure: false,
  });
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState<ProviderInstanceId | null>(null);

  const setUp = async () => {
    setError(null);
    setInstalling(true);
    const prepared = await prepare({ environmentId, input: { agentId: INVINCIBLE_AGENT_ID } });
    const result =
      prepared._tag === "Failure" || instanceId !== undefined
        ? prepared
        : await persistProviderInstance({
            operation: "create",
            instanceId: NEW_INSTANCE_ID,
            instance: {
              driver: DRIVER,
              enabled: true,
              displayName: NAME,
              config: { agentId: INVINCIBLE_AGENT_ID, distribution: "auto" },
            },
          });
    if (result._tag === "Success") {
      const added = instanceId ?? NEW_INSTANCE_ID;
      await onSetUp(added);
      setSigningIn(added);
    } else if (!isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      setError(cause instanceof Error ? cause.message : `${NAME} could not be installed.`);
    }
    setInstalling(false);
  };

  const offer = (
    <div className="flex min-h-10 items-center gap-3 py-1">
      <RowIcon>
        <ProviderInstanceIcon
          driverKind={DRIVER}
          displayName={NAME}
          acpRegistryAgentId={INVINCIBLE_AGENT_ID}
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
        variant={primary ? "default" : "outline"}
        aria-label={`Set up: ${NAME}`}
        disabled={!canSetUp || installing}
        onClick={() => void setUp()}
      >
        {installing ? "Installing…" : "Set up"}
      </Button>
    </div>
  );
  return (
    <>
      {needsSetUp ? offer : children}
      {signingIn === null ? null : (
        <Dialog open onOpenChange={() => setSigningIn(null)}>
          <WizardPopup size="wide">
            <WizardHeader
              title={`Sign in to ${NAME}`}
              description="Choose the service whose models it uses, and enter your API key for it."
            />
            <ProviderWizardAuthenticationStep
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={signingIn}
              onFinish={() => setSigningIn(null)}
            />
          </WizardPopup>
        </Dialog>
      )}
    </>
  );
}
