/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English until its words join the catalogs (FORK.md) */
import type { AgentProfile, AgentProfiles } from "@t3tools/contracts/agentProfiles";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { cn } from "../../../lib/cn";
import { SettingsSection } from "./SettingsSection";

const RUNTIME_MODE_LABELS: Readonly<Record<RuntimeMode, string>> = {
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

function profileSummary(profile: AgentProfile): string {
  const parts = [
    profile.modelSelection?.model,
    profile.runtimeMode === undefined ? undefined : RUNTIME_MODE_LABELS[profile.runtimeMode],
    profile.mcpServers === undefined ? undefined : `MCP: ${profile.mcpServers.join(", ")}`,
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? "Project defaults" : parts.join(" · ");
}

/**
 * The environment's agent profiles: rename, edit, or remove. New ones are saved from a new task's
 * Profile control or the web composer. `profiles` is null when the selected environments differ.
 */
export function AgentProfilesSection(props: {
  readonly profiles: AgentProfiles | null;
  readonly disabled: boolean;
  readonly onChange: (patch: ServerSettingsPatch) => void;
}) {
  const profiles = props.profiles ?? [];
  const replace = (id: string, change: (profile: AgentProfile) => AgentProfile) =>
    props.onChange({
      agentProfiles: profiles.map((profile) => (profile.id === id ? change(profile) : profile)),
    });
  const ask = (
    title: string,
    initialValue: string,
    placeholder: string,
    onConfirm: (value: string) => void,
  ) => void Dialog.prompt({ title, initialValue, placeholder, confirmText: "Save", onConfirm });

  return (
    <SettingsSection
      title="Agent profiles"
      trailing={
        props.profiles === null ? (
          <Text className="text-xs text-foreground-muted">Mixed</Text>
        ) : null
      }
      footer="A profile starts a task with its own agent, model and permissions; pick one from a new task's Profile control. Claude Code and Codex follow a profile's instructions; an edit reaches new threads, and running Codex threads on their next turn. An MCP server list limits the thread to those servers; only Claude Code can hold that limit."
    >
      {profiles.length === 0 ? (
        <View className="px-4 py-3">
          <Text className="text-sm text-foreground-muted">
            {props.profiles === null
              ? "The selected environments have different profiles. Pick one environment to edit them."
              : "No profiles yet. Save one from the model picker in the web or desktop composer."}
          </Text>
        </View>
      ) : null}
      {profiles.map((profile, index) => (
        <View
          key={profile.id}
          className={cn("gap-2 px-4 py-3", index > 0 && "border-t border-border-subtle")}
        >
          <View className="gap-0.5">
            <Text className="text-base text-foreground">{profile.name}</Text>
            <Text className="text-sm text-foreground-muted">{profileSummary(profile)}</Text>
            {profile.instructions ? (
              <Text className="text-sm text-foreground-muted" numberOfLines={2}>
                {profile.instructions}
              </Text>
            ) : null}
          </View>
          <View className="flex-row flex-wrap gap-1">
            <Button
              label="Rename"
              tone="text"
              size="compact"
              disabled={props.disabled}
              onPress={() =>
                ask("Rename profile", profile.name, "Profile name", (value) => {
                  const name = value.trim().slice(0, 80);
                  if (name !== "") replace(profile.id, (current) => ({ ...current, name }));
                })
              }
            />
            <Button
              label="Instructions"
              tone="text"
              size="compact"
              disabled={props.disabled}
              onPress={() =>
                ask(
                  "Instructions",
                  profile.instructions ?? "",
                  "Instructions for the agent",
                  (value) =>
                    replace(profile.id, ({ instructions: _old, ...current }) =>
                      value.trim() === "" ? current : { ...current, instructions: value.trim() },
                    ),
                )
              }
            />
            <Button
              label="MCP servers"
              tone="text"
              size="compact"
              disabled={props.disabled}
              onPress={() =>
                ask(
                  "Only these MCP servers",
                  profile.mcpServers?.join(", ") ?? "",
                  "Comma-separated; empty keeps them all",
                  (value) => {
                    const names = value
                      .split(",")
                      .map((name) => name.trim())
                      .filter((name) => name !== "");
                    replace(profile.id, ({ mcpServers: _old, ...current }) =>
                      names.length === 0 ? current : { ...current, mcpServers: names },
                    );
                  },
                )
              }
            />
            <Button
              label="Remove"
              accessibilityLabel={`Remove the profile ${profile.name}`}
              tone="text"
              size="compact"
              disabled={props.disabled}
              onPress={() =>
                props.onChange({
                  agentProfiles: profiles.filter((candidate) => candidate.id !== profile.id),
                })
              }
            />
          </View>
        </View>
      ))}
    </SettingsSection>
  );
}
