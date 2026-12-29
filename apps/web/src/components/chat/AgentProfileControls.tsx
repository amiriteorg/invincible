// oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md)
import type { AgentProfile } from "@t3tools/contracts/agentProfiles";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { BookmarkPlusIcon, UserRoundCogIcon } from "lucide-react";
import { useState } from "react";

import { useAgentProfileDraftStore } from "../../agentProfileDraftStore";
import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from "./ComposerControl";
import { composerFloatingLayerProps } from "./composerEventScope";

const NONE = "";

/** A new thread's agent profile: picking one sets the draft's model and permissions to its own. */
export function AgentProfileMenu(props: {
  environmentId: EnvironmentId;
  draftId: DraftId;
  size: ComposerControlSize;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const profiles = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.agentProfiles,
  );
  const chosenId = useAgentProfileDraftStore((state) => state.byDraft[props.draftId]);
  const choose = useAgentProfileDraftStore((state) => state.choose);
  if (profiles.length === 0) return null;
  const chosen = profiles.find((profile) => profile.id === chosenId);
  const pick = (profileId: string) => {
    const profile = profiles.find((candidate) => candidate.id === profileId);
    choose(props.draftId, profile?.id ?? null);
    if (profile?.modelSelection !== undefined)
      useComposerDraftStore.getState().setModelSelection(props.draftId, profile.modelSelection, {
        explicit: true,
        replaceOptions: true,
      });
    if (profile?.runtimeMode !== undefined) props.onRuntimeModeChange(profile.runtimeMode);
  };
  return (
    <Menu>
      <MenuTrigger
        render={
          <ComposerControl
            size={props.size}
            className="ps-1.5"
            aria-label={chosen ? `Agent profile: ${chosen.name}` : "Agent profile"}
            data-agent-profile-trigger
          />
        }
      >
        <ComposerControlIcon icon={UserRoundCogIcon} size={props.size} />
        <span data-composer-control-label className="max-w-32 truncate">
          {chosen?.name ?? "Profile"}
        </span>
      </MenuTrigger>
      <MenuPopup side="top" align="start" {...composerFloatingLayerProps}>
        <MenuRadioGroup value={chosen?.id ?? NONE} onValueChange={(value) => pick(String(value))}>
          <MenuRadioItem value={NONE}>No profile</MenuRadioItem>
          {profiles.map((profile) => (
            <MenuRadioItem key={profile.id} value={profile.id}>
              {profile.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

/** Saves the picked model and permissions as an agent profile; a name already taken updates that one. */
export function SaveAgentProfile(props: {
  environmentId: EnvironmentId;
  modelSelection: ModelSelection;
  runtimeMode: RuntimeMode;
}) {
  const profiles = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.agentProfiles,
  );
  const updateSettings = useUpdateEnvironmentSettings(props.environmentId);
  const [name, setName] = useState<string | null>(null);
  if (name === null)
    return (
      <button
        type="button"
        className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-muted-foreground text-xs outline-none hover:bg-foreground/[0.09] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => setName("")}
      >
        <BookmarkPlusIcon aria-hidden="true" className="size-3.5" />
        Save as profile
      </button>
    );
  const trimmed = name.trim();
  const existing = profiles.find((profile) => profile.name.toLowerCase() === trimmed.toLowerCase());
  const save = () => {
    if (trimmed === "") return;
    const saved: AgentProfile = {
      ...existing,
      id: existing?.id ?? randomUUID(),
      name: existing?.name ?? trimmed,
      modelSelection: props.modelSelection,
      runtimeMode: props.runtimeMode,
    };
    updateSettings({
      agentProfiles: existing
        ? profiles.map((profile) => (profile.id === existing.id ? saved : profile))
        : [...profiles, saved],
    });
    setName(null);
  };
  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <input
        autoFocus
        aria-label="Profile name"
        placeholder="Profile name"
        maxLength={80}
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          // Escape leaves naming without closing the picker around it.
          if (event.key === "Escape") {
            event.stopPropagation();
            setName(null);
          }
          // The picker's typeahead and arrow keys would otherwise take the field's keys.
          event.stopPropagation();
        }}
        className="h-7 w-36 rounded-md border border-border bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      />
      <button
        type="submit"
        disabled={trimmed === ""}
        className="h-7 cursor-pointer rounded-md px-2 text-xs font-medium text-foreground hover:bg-foreground/[0.09] disabled:cursor-default disabled:opacity-50"
      >
        {existing ? "Update" : "Save"}
      </button>
    </form>
  );
}
