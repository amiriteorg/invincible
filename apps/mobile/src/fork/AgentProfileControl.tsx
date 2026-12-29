/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English until its words join the catalogs (FORK.md) */
import type { AgentProfile } from "@t3tools/contracts/agentProfiles";

import { ComposerInlineControl } from "../components/ComposerToolbar";
import * as Dialog from "../components/ui/Dialog";
import { useNewTaskFlow } from "../features/threads/new-task-flow-provider";
import { useServerConfigs } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { chooseAgentProfile, useAgentProfileForDraft } from "./agentProfileDrafts";

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** A new task's agent profile: picking one sets the draft's model and permissions to its own. */
export function AgentProfileControl(props: { readonly disabled: boolean }) {
  const flow = useNewTaskFlow();
  const serverConfigs = useServerConfigs();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "agent profile save",
    reportFailure: true,
  });
  const chosenId = useAgentProfileForDraft(flow.draftKey);
  const environmentId = flow.selectedEnvironmentId;
  const profiles =
    environmentId === null ? [] : (serverConfigs.get(environmentId)?.settings.agentProfiles ?? []);
  if (profiles.length === 0 || flow.draftKey === null || environmentId === null) return null;
  const draftKey = flow.draftKey;
  const chosen = profiles.find((profile) => profile.id === chosenId);

  const apply = (profile: AgentProfile | null) => {
    chooseAgentProfile(draftKey, profile?.id ?? null);
    const selection = profile?.modelSelection;
    const option =
      selection === undefined
        ? undefined
        : flow.modelOptions.find(
            (candidate) =>
              candidate.selection.instanceId === selection.instanceId &&
              candidate.selection.model === selection.model,
          );
    if (option !== undefined) flow.setSelectedModelKey(option.key, selection?.options);
    if (profile?.runtimeMode !== undefined) flow.setRuntimeMode(profile.runtimeMode);
  };

  const saveCurrent = () =>
    Dialog.prompt({
      title: "Save as profile",
      message: "This task's model and permissions, under a name.",
      placeholder: "Profile name",
      initialValue: "",
      confirmText: "Save",
      onConfirm: (value) => {
        const name = value.trim().slice(0, 80);
        if (name === "" || flow.selectedModel === null) return;
        const existing = profiles.find(
          (profile) => profile.name.toLowerCase() === name.toLowerCase(),
        );
        const saved: AgentProfile = {
          ...existing,
          id: existing?.id ?? newId(),
          name: existing?.name ?? name,
          modelSelection: flow.selectedModel,
          runtimeMode: flow.runtimeMode,
        };
        void updateSettings({
          environmentId,
          input: {
            patch: {
              agentProfiles: existing
                ? profiles.map((profile) => (profile.id === existing.id ? saved : profile))
                : [...profiles, saved],
            },
          },
        });
      },
    });

  return (
    <ComposerInlineControl
      accessibilityHint="Chooses the agent profile this task starts with"
      accessibilityLabel={chosen ? `Agent profile: ${chosen.name}` : "Agent profile"}
      disabled={props.disabled}
      icon="person.crop.circle"
      label={chosen?.name ?? "Profile"}
      maxWidth="100%"
      onPress={() =>
        void Dialog.choose("Agent profile", [
          ...profiles.map((profile) => ({ text: profile.name, onPress: () => apply(profile) })),
          ...(chosen ? [{ text: "No profile", onPress: () => apply(null) }] : []),
          { text: "Save current as profile…", onPress: saveCurrent },
          { text: "Cancel", style: "cancel" as const },
        ])
      }
    />
  );
}
