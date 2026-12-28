/** The fork's own agent among a server's agents (FORK.md, 11.). */
import {
  officialAcpRegistryIconUrlForAgentId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";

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

/** For lists people read; which agent a new thread gets by default is decided elsewhere and stays as it was. */
export function invincibleAgentFirst<Row>(
  rows: ReadonlyArray<Row>,
  isOwn: (row: Row) => boolean,
): Row[] {
  return [...rows.filter(isOwn), ...rows.filter((row) => !isOwn(row))];
}
