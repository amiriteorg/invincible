// oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md)
import type { AgentProfile } from "@t3tools/contracts/agentProfiles";
import { useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type DraftProfile = AgentProfile & { readonly servers: string; readonly notes: string };

const toDraft = (profiles: ReadonlyArray<AgentProfile>): ReadonlyArray<DraftProfile> =>
  profiles.map((profile) => ({
    ...profile,
    servers: profile.mcpServers?.join(", ") ?? "",
    notes: profile.instructions ?? "",
  }));

const toProfiles = (draft: ReadonlyArray<DraftProfile>): ReadonlyArray<AgentProfile> =>
  draft.map(({ servers, notes, mcpServers: _servers, instructions: _notes, ...profile }) => {
    const names = servers
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "");
    return {
      ...profile,
      name: profile.name.trim(),
      ...(names.length === 0 ? {} : { mcpServers: names }),
      ...(notes.trim() === "" ? {} : { instructions: notes.trim() }),
    };
  });

/** JSON with each object's keys sorted, so a profile saved in another key order still reads as unchanged. */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_key, part: unknown) =>
    part !== null && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(
          Object.entries(part).toSorted(([left], [right]) => left.localeCompare(right)),
        )
      : part,
  );

/** Named ways to start a thread, made from the composer's model picker and edited here. */
export function AgentProfilesSettings() {
  const m = useMessages();
  const saved = useScopedSettings((settings) => settings.agentProfiles);
  const updateSettings = useUpdateScopedSettings();
  const source = canonical(saved);
  const [draft, setDraft] = useState(() => toDraft(saved));
  const [draftSource, setDraftSource] = useState(source);
  if (draftSource !== source) {
    setDraftSource(source);
    setDraft(toDraft(saved));
  }
  const profiles = toProfiles(draft);
  const changed = canonical(profiles) !== source;
  const complete = profiles.every((profile) => profile.name !== "");
  const edit = (index: number, change: Partial<DraftProfile>) =>
    setDraft(draft.map((profile, at) => (at === index ? { ...profile, ...change } : profile)));

  return (
    <SettingsSection
      id="agent-profiles"
      title="Agent profiles"
      description="A profile starts a thread with its own agent, model and permissions. Make one with Save as profile in the composer's model picker, then pick it on a new thread, or name it to t3_thread_launch or thread start --profile."
    >
      <SettingsRow
        serverScoped
        settingKeys={["agentProfiles"]}
        id="agent-profiles-list"
        title="Profiles"
        description="Claude Code and Codex follow a profile's instructions; edits reach new threads and running Codex ones. A list of MCP servers limits a thread to them; only Claude Code can hold that limit."
      >
        <div className="flex max-w-3xl flex-col gap-3 pt-2 pb-3.5">
          {draft.map((profile, index) => (
            <div key={profile.id} className="flex flex-col gap-2 rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <Input
                  nativeInput
                  size="sm"
                  className="w-56"
                  aria-label="Profile name"
                  value={profile.name}
                  maxLength={80}
                  onChange={(event) => edit(index, { name: event.target.value })}
                />
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {[
                    profile.modelSelection?.model,
                    profile.runtimeMode && m(runtimeModeConfig[profile.runtimeMode].label),
                  ]
                    .filter(Boolean)
                    .join(" · ") || "Project defaults"}
                </span>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Delete ${profile.name}`}
                  onClick={() => setDraft(draft.filter((_, at) => at !== index))}
                >
                  <XIcon />
                </Button>
              </div>
              <Textarea
                size="sm"
                aria-label="Instructions"
                placeholder="Instructions (optional)"
                value={profile.notes}
                onChange={(event) => edit(index, { notes: event.target.value })}
              />
              <Input
                nativeInput
                size="sm"
                aria-label="MCP servers"
                placeholder="Only these MCP servers, comma-separated (optional; empty keeps them all)"
                value={profile.servers}
                onChange={(event) => edit(index, { servers: event.target.value })}
              />
            </div>
          ))}
          {draft.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No profiles yet. Open the model picker in the composer and choose Save as profile.
            </p>
          ) : null}
          {changed ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={!complete}
                onClick={() =>
                  updateSettings(
                    { agentProfiles: profiles },
                    { onFailed: () => setDraft(toDraft(saved)) },
                  )
                }
              >
                Save profiles
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDraft(toDraft(saved))}>
                Discard
              </Button>
              {complete ? null : (
                <span className="text-xs text-muted-foreground">Every profile needs a name.</span>
              )}
            </div>
          ) : null}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
