/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md) */
import {
  agentModels,
  isInvincibleAgent,
  moveAgentModel,
  withAgentModels,
} from "@t3tools/client-runtime/invincible-agent";
import { agentRouteId, type AgentRoute } from "@t3tools/contracts/agentRoutes";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import { ArrowDownIcon, ArrowUpIcon, Trash2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { ensureLocalApi } from "../../localApi";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SettingsRow } from "./settingsLayout";

/** On the sign-in's button once it adds a model to those the agent has. */
export const ADD_MODEL = "Add a model";

/**
 * The models an Invincible-Agent has keys for, in the order smart routing goes by: the everyday one first, the
 * strongest last. Its sign-in, above, adds them.
 */
export function AgentModelsSection({
  instance,
  readOnly,
  onUpdate,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean>;
}) {
  const [saving, setSaving] = useState(false);
  const models = agentModels(instance);
  if (!isInvincibleAgent(instance) || models.length === 0) return null;
  const several = models.length > 1;
  const disabled = readOnly || saving;

  async function save(next: ReadonlyArray<AgentRoute>) {
    setSaving(true);
    await onUpdate(withAgentModels(instance, next)).finally(() => setSaving(false));
  }

  async function takeOut(route: AgentRoute) {
    const keyStays =
      route.keyEnv === undefined ||
      models.some((each) => each !== route && each.keyEnv === route.keyEnv);
    const confirmed = await ensureLocalApi().dialogs.confirm(
      `Remove ${route.model}${keyStays ? "" : ` and its ${route.name ?? "API"} key`}? Threads and bots that picked it will ask you to choose another.`,
    );
    if (confirmed) await save(models.filter((each) => each !== route));
  }

  return (
    <SettingsRow
      title="Keys and smart routing"
      description={
        several
          ? "Smart routing starts on the first, moves down the list when the work is stuck, and to another when a key or an endpoint fails. A thread can use one of them alone instead."
          : "Add another to have smart routing choose between them, or to pick one for each thread."
      }
    >
      <ol
        className="mt-1 divide-y divide-border/60"
        aria-label="Smart routing, everyday to strongest"
      >
        {models.map((route, index) => {
          const name = agentRouteId(route);
          return (
            <li key={name} className="flex min-h-11 items-center gap-3 py-1.5">
              <span className="w-4 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                {index + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">{route.model}</span>
                  {several && index === 0 ? <Badge variant="secondary">Everyday</Badge> : null}
                  {several && index === models.length - 1 ? (
                    <Badge variant="secondary">Strongest</Badge>
                  ) : null}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {[route.name ?? route.baseUrl, priceLabel(route)].filter(Boolean).join(" · ")}
                </span>
              </span>
              {several ? (
                <span className="flex shrink-0 items-center">
                  <RowAction
                    tip="Move up"
                    label={`Move ${name} up in smart routing`}
                    disabled={disabled || index === 0}
                    onClick={() => void save(moveAgentModel(models, index, index - 1))}
                  >
                    <ArrowUpIcon />
                  </RowAction>
                  <RowAction
                    tip="Move down"
                    label={`Move ${name} down in smart routing`}
                    disabled={disabled || index === models.length - 1}
                    onClick={() => void save(moveAgentModel(models, index, index + 1))}
                  >
                    <ArrowDownIcon />
                  </RowAction>
                  <RowAction
                    tip="Remove"
                    label={`Remove ${name} from the agent`}
                    disabled={disabled}
                    onClick={() => void takeOut(route)}
                  >
                    <Trash2Icon />
                  </RowAction>
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </SettingsRow>
  );
}

function priceLabel({ price }: AgentRoute) {
  const [input, output] = price?.split(",") ?? [];
  return input && output ? `$${input.trim()} in, $${output.trim()} out per 1M tokens` : null;
}

function RowAction({
  tip,
  label,
  disabled,
  onClick,
  children,
}: {
  readonly tip: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        />
      }
      label={tip}
    >
      {children}
    </SharedTooltipTrigger>
  );
}
