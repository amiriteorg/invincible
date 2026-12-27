// oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md)
import type { GuardRule } from "@t3tools/contracts/guardRules";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const ACTIONS = { deny: "Block", ask: "Ask first" } as const;
const TARGETS = { command: "Command", write: "File write" } as const;
const PLACEHOLDERS = { command: "git push --force", write: ".env*" } as const;

type DraftRule = { readonly action: GuardRule["action"]; readonly on: GuardRule["on"] } & {
  readonly pattern: string;
  readonly reason: string;
};

const toDraft = (rules: ReadonlyArray<GuardRule>): ReadonlyArray<DraftRule> =>
  rules.map((rule) => ({ ...rule, reason: rule.reason ?? "" }));

const toRules = (draft: ReadonlyArray<DraftRule>): ReadonlyArray<GuardRule> =>
  draft.map(({ reason, ...rule }) => {
    const trimmed = { ...rule, pattern: rule.pattern.trim() };
    return reason.trim() === "" ? trimmed : { ...trimmed, reason: reason.trim() };
  });

/** Commands and file writes agents may not do, or must ask about first, server-wide or for one project. */
export function GuardRulesSettings() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["guardRules"]);
  const { scope, targets } = useSettingsScope();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const saved = mixed ? [] : settings.guardRules;
  const source = `${targets.map((target) => `${target.environmentId}:${target.projectId}`).join(",")}|${mixed}|${JSON.stringify(saved)}`;
  const [draft, setDraft] = useState(() => toDraft(saved));
  const [draftSource, setDraftSource] = useState(source);
  if (draftSource !== source) {
    setDraftSource(source);
    setDraft(toDraft(saved));
  }
  const rules = toRules(draft);
  const changed = JSON.stringify(rules) !== JSON.stringify(saved);
  const complete = rules.every((rule) => rule.pattern !== "");
  const edit = (index: number, change: Partial<DraftRule>) =>
    setDraft(draft.map((rule, at) => (at === index ? { ...rule, ...change } : rule)));

  return (
    <SettingsSection
      id="guard-rules"
      title="Guard rules"
      description="Claude Code checks each command and file write against these rules. Other agents can't, so while rules apply they ask before every command and file change instead."
    >
      <SettingsRow
        serverScoped
        settingKeys={["guardRules"]}
        mixed={mixed}
        id="guard-rules-list"
        title={isProjectScope ? "Rules for this project" : "Rules for every project"}
        description={
          isProjectScope
            ? "What agents here may not do, or must ask about first. These replace the rules for every project."
            : "What agents may not do, or must ask about first."
        }
      >
        <div className="flex max-w-3xl flex-col gap-2 pt-2 pb-3.5">
          {mixed ? (
            <p className="text-xs text-muted-foreground">
              The selected projects have different rules. Saving gives them all these.
            </p>
          ) : null}
          {draft.map((rule, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- rules have no identity but their place in the list
            <div key={index} className="flex flex-wrap items-center gap-2">
              <Select
                value={rule.action}
                items={ACTIONS}
                onValueChange={(action) => action !== null && edit(index, { action })}
              >
                <SelectTrigger size="sm" className="w-28" aria-label="Action">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {(["deny", "ask"] as const).map((action) => (
                    <SelectItem hideIndicator key={action} value={action}>
                      {ACTIONS[action]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Select
                value={rule.on}
                items={TARGETS}
                onValueChange={(on) => on !== null && edit(index, { on })}
              >
                <SelectTrigger size="sm" className="w-28" aria-label="Applies to">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {(["command", "write"] as const).map((on) => (
                    <SelectItem hideIndicator key={on} value={on}>
                      {TARGETS[on]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Input
                nativeInput
                size="sm"
                className="w-56"
                aria-label="Pattern"
                placeholder={PLACEHOLDERS[rule.on]}
                value={rule.pattern}
                onChange={(event) => edit(index, { pattern: event.target.value })}
              />
              <Input
                nativeInput
                size="sm"
                className="min-w-40 flex-1"
                aria-label="Reason"
                placeholder="Reason shown to the agent (optional)"
                value={rule.reason}
                onChange={(event) => edit(index, { reason: event.target.value })}
              />
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Remove rule"
                onClick={() => setDraft(draft.filter((_, at) => at !== index))}
              >
                <XIcon />
              </Button>
            </div>
          ))}
          {draft.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No rules. A command rule matches each part of a shell line from its start; a file rule
              matches a name anywhere (<code>.env</code>), a path from the project's folder (
              <code>src/**</code>, <code>../**</code> for anything outside it), or from{" "}
              <code>/</code> or <code>~/</code>. <code>*</code> matches anything.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setDraft([...draft, { action: "deny", on: "command", pattern: "", reason: "" }])
              }
            >
              <PlusIcon />
              Add rule
            </Button>
            {changed ? (
              <>
                <Button
                  size="sm"
                  disabled={!complete}
                  onClick={() =>
                    updateSettings(
                      { guardRules: rules },
                      { onFailed: () => setDraft(toDraft(saved)) },
                    )
                  }
                >
                  Save rules
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDraft(toDraft(saved))}>
                  Discard
                </Button>
                {complete ? null : (
                  <span className="text-xs text-muted-foreground">Every rule needs a pattern.</span>
                )}
              </>
            ) : null}
          </div>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
