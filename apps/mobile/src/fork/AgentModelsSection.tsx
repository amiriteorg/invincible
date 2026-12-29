/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md) */
import { agentModels, moveAgentModel } from "@t3tools/client-runtime/invincible-agent";
import { agentRouteId, type AgentRoute } from "@t3tools/contracts/agentRoutes";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { ControlPill } from "../components/ui/ControlPill";
import * as Dialog from "../components/ui/Dialog";
import { ListActionRow } from "../components/ui/ListActionRow";
import { Menu } from "../components/ui/Menu";
import { SettingsSection } from "../features/settings/components/SettingsSection";

/** The account menu's entry once a sign-in adds a model to those the agent has. */
export const ADD_MODEL = "Add a model";

/**
 * The models an Invincible-Agent has keys for, in the order smart routing goes by: the everyday one first, the
 * strongest last. A sign-in on the Providers page adds them.
 */
export function AgentModelsSection({
  instance,
  disabled,
  onChange,
  onAdd,
}: {
  readonly instance: ProviderInstanceConfig | undefined;
  readonly disabled: boolean;
  readonly onChange: (models: ReadonlyArray<AgentRoute>) => void;
  readonly onAdd: () => void;
}) {
  const models = agentModels(instance);
  if (models.length === 0) return null;
  const several = models.length > 1;

  function act(route: AgentRoute, index: number, action: string) {
    if (disabled) return;
    if (action === "up") onChange(moveAgentModel(models, index, index - 1));
    else if (action === "down") onChange(moveAgentModel(models, index, index + 1));
    else if (action === "remove") {
      const keyStays =
        route.keyEnv === undefined ||
        models.some((each) => each !== route && each.keyEnv === route.keyEnv);
      Dialog.alert(
        `Remove ${route.model}?`,
        `${keyStays ? "" : `Its ${route.name ?? "API"} key is removed too. `}Threads and bots that picked it will ask you to choose another.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Remove",
            style: "destructive",
            onPress: () => onChange(models.filter((each) => each !== route)),
          },
        ],
      );
    }
  }

  return (
    <SettingsSection
      title="Keys and smart routing"
      footer={
        several
          ? "Smart routing starts on the first, moves down the list when the work is stuck, and to another when a key or an endpoint fails. A thread can use one of them alone instead."
          : "Add another to have smart routing choose between them, or to pick one for each thread."
      }
    >
      {models.map((route, index) => {
        const name = agentRouteId(route);
        const place =
          several && index === 0
            ? "Everyday"
            : several && index === models.length - 1
              ? "Strongest"
              : null;
        return (
          <View
            key={name}
            className={
              index > 0
                ? "min-h-16 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3"
                : "min-h-16 flex-row items-center gap-3 px-4 py-3"
            }
          >
            <View className="min-w-0 shrink grow gap-0.5">
              <Text textRole="body" className="text-foreground" numberOfLines={1}>
                {route.model}
              </Text>
              <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
                {[route.name ?? route.baseUrl, place].filter(Boolean).join(" · ")}
              </Text>
            </View>
            {several ? (
              <Menu
                accessible
                accessibilityRole="button"
                accessibilityLabel={`${name} options`}
                title={name}
                actions={[
                  {
                    id: "up",
                    title: "Move up",
                    image: "arrow.up",
                    attributes: { disabled: disabled || index === 0 },
                  },
                  {
                    id: "down",
                    title: "Move down",
                    image: "arrow.down",
                    attributes: { disabled: disabled || index === models.length - 1 },
                  },
                  {
                    id: "remove",
                    title: "Remove",
                    image: "trash",
                    attributes: { destructive: true, disabled },
                  },
                ]}
                onPressAction={({ nativeEvent }) => act(route, index, nativeEvent.event)}
              >
                <ControlPill icon="ellipsis" accessibilityLabel={`${name} options`} />
              </Menu>
            ) : null}
          </View>
        );
      })}
      <View className="border-t border-border-subtle">
        <ListActionRow
          icon="plus"
          label={ADD_MODEL}
          description="Its key goes in on Providers."
          disabled={disabled}
          onPress={onAdd}
        />
      </View>
    </SettingsSection>
  );
}
