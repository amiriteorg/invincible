/** The fork's own agent among a server's agents (FORK.md, 11.). */
import { officialAcpRegistryIconUrlForAgentId } from "@t3tools/contracts/acpRegistry";
import {
  AGENT_ROUTES_VARIABLE,
  agentRoutesOf,
  type AgentRoute,
} from "@t3tools/contracts/agentRoutes";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

export const INVINCIBLE_AGENT_ID = "invincible-agent";

export function isInvincibleAgent(instance: ProviderInstanceConfig | undefined): boolean {
  if (instance?.driver !== "acpRegistry") return false;
  const config = instance.config as Readonly<Record<string, unknown>> | null | undefined;
  return config?.source !== "local" && config?.agentId === INVINCIBLE_AGENT_ID;
}

/** The registry has no picture of it, so both clients draw their own where a server names this one. */
export function isInvincibleAgentIcon(iconUrl: string | null | undefined): boolean {
  return iconUrl === officialAcpRegistryIconUrlForAgentId(INVINCIBLE_AGENT_ID);
}

/** Checked and not there, though it reports the fields of an ACP agent still being checked: only it offers an install. */
export const awaitsAgentInstall = (
  provider: Pick<ServerProvider, "driver" | "installed" | "setup">,
): boolean =>
  provider.driver === "acpRegistry" && !provider.installed && provider.setup?.canInstall === true;

/** For lists people read; which agent a new thread gets by default is decided elsewhere and stays as it was. */
export function invincibleAgentFirst<Row>(
  rows: ReadonlyArray<Row>,
  isOwn: (row: Row) => boolean,
): Row[] {
  return [...rows.filter(isOwn), ...rows.filter((row) => !isOwn(row))];
}

/** The models it has, everyday first and strongest last; none until its sign-in makes a list of them. */
export const agentModels = (
  instance: ProviderInstanceConfig | undefined,
): ReadonlyArray<AgentRoute> =>
  isInvincibleAgent(instance) ? (agentRoutesOf(instance) ?? []) : [];

/** The instance with its models as given: fewer of them, or in another order. A key no model uses any more goes too. */
export function withAgentModels(
  instance: ProviderInstanceConfig,
  models: ReadonlyArray<AgentRoute>,
): ProviderInstanceConfig {
  const used = new Set(models.map(({ keyEnv }) => keyEnv));
  const unused = new Set(
    agentModels(instance).flatMap(({ keyEnv }) =>
      keyEnv === undefined || used.has(keyEnv) ? [] : [keyEnv],
    ),
  );
  return {
    ...instance,
    environment: (instance.environment ?? []).flatMap((variable) => {
      if (unused.has(variable.name)) return [];
      if (variable.name !== AGENT_ROUTES_VARIABLE) return [variable];
      return models.length === 0 ? [] : [{ ...variable, value: JSON.stringify(models) }];
    }),
  };
}

/** The models with the one at `from` moved to `to`. */
export function moveAgentModel(models: ReadonlyArray<AgentRoute>, from: number, to: number) {
  const next = [...models];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
