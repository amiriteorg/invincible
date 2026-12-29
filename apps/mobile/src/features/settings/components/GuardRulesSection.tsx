/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English until its words join the catalogs (FORK.md) */
import type { GuardRule, GuardRules } from "@t3tools/contracts/guardRules";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { cn } from "../../../lib/cn";
import { SettingsSection } from "./SettingsSection";

const ACTIONS = { deny: "Block", ask: "Ask first" } as const;
const TARGETS = { command: "Command", write: "File write" } as const;
const PLACEHOLDERS = { command: "git push --force", write: ".env*" } as const;

function Choice<K extends string>(props: {
  readonly labels: Readonly<Record<K, string>>;
  readonly value: K;
  readonly disabled: boolean;
  readonly onChange: (value: K) => void;
}) {
  return (
    <View className="flex-row gap-2">
      {(Object.keys(props.labels) as K[]).map((key) => (
        <Pressable
          key={key}
          accessibilityRole="radio"
          accessibilityState={{ checked: props.value === key, disabled: props.disabled }}
          disabled={props.disabled}
          onPress={() => props.onChange(key)}
          className={cn(
            "rounded-full px-3 py-1.5 active:opacity-70",
            props.value === key ? "bg-primary" : "bg-secondary",
          )}
        >
          <Text
            className={cn(
              "text-sm",
              props.value === key ? "text-primary-foreground" : "text-secondary-foreground",
            )}
          >
            {props.labels[key]}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * The rules for every project, or for the one selected: a list to remove from and a form to add
 * to. `rules` is null when the selected targets differ; adding then gives them all one list.
 */
export function GuardRulesSection(props: {
  readonly rules: GuardRules | null;
  readonly projectSelected: boolean;
  readonly disabled: boolean;
  readonly onChange: (patch: ServerSettingsPatch) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [action, setAction] = useState<GuardRule["action"]>("deny");
  const [on, setOn] = useState<GuardRule["on"]>("command");
  const [pattern, setPattern] = useState("");
  const [reason, setReason] = useState("");
  const rules = props.rules ?? [];
  const add = () => {
    const rule: GuardRule = {
      action,
      on,
      pattern: pattern.trim(),
      ...(reason.trim() === "" ? {} : { reason: reason.trim() }),
    };
    props.onChange({ guardRules: [...rules, rule] });
    setPattern("");
    setReason("");
    setAdding(false);
  };
  return (
    <SettingsSection
      title="Guard rules"
      trailing={
        props.rules === null ? <Text className="text-xs text-foreground-muted">Mixed</Text> : null
      }
      footer={`Claude Code checks each command and file write against these rules. Other agents can't, so while rules apply they ask before every command and file change instead.${props.projectSelected ? " This project's rules replace the ones for every project." : ""}`}
    >
      {rules.map((rule, index) => (
        <View
          // oxlint-disable-next-line react/no-array-index-key -- rules have no identity but their place in the list
          key={index}
          className={cn(
            "flex-row items-center gap-3 px-4 py-3",
            index > 0 && "border-t border-border-subtle",
          )}
        >
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-sm text-foreground-muted">
              {`${ACTIONS[rule.action]} · ${TARGETS[rule.on]}`}
            </Text>
            <Text className="text-base text-foreground">{rule.pattern}</Text>
            {rule.reason ? (
              <Text className="text-sm text-foreground-muted">{rule.reason}</Text>
            ) : null}
          </View>
          <Button
            label="Remove"
            accessibilityLabel={`Remove the rule for ${rule.pattern}`}
            tone="text"
            size="compact"
            disabled={props.disabled}
            onPress={() => props.onChange({ guardRules: rules.filter((_, at) => at !== index) })}
          />
        </View>
      ))}
      <View className={cn("gap-3 px-4 py-3", rules.length > 0 && "border-t border-border-subtle")}>
        {adding ? (
          <>
            <Choice
              labels={ACTIONS}
              value={action}
              disabled={props.disabled}
              onChange={setAction}
            />
            <Choice labels={TARGETS} value={on} disabled={props.disabled} onChange={setOn} />
            <AppTextInput
              accessibilityLabel="Pattern"
              value={pattern}
              onChangeText={setPattern}
              placeholder={PLACEHOLDERS[on]}
              editable={!props.disabled}
              autoCapitalize="none"
              autoCorrect={false}
              className="min-h-10 rounded-xl px-3 py-2 text-base text-foreground"
            />
            <AppTextInput
              accessibilityLabel="Reason"
              value={reason}
              onChangeText={setReason}
              placeholder="Reason shown to the agent (optional)"
              editable={!props.disabled}
              className="min-h-10 rounded-xl px-3 py-2 text-base text-foreground"
            />
            <View className="flex-row gap-2">
              <Button
                label="Add"
                tone="primary"
                size="compact"
                disabled={props.disabled || pattern.trim() === ""}
                onPress={add}
              />
              <Button label="Cancel" tone="text" size="compact" onPress={() => setAdding(false)} />
            </View>
          </>
        ) : (
          <Button
            label="Add rule"
            size="compact"
            disabled={props.disabled}
            onPress={() => setAdding(true)}
          />
        )}
      </View>
    </SettingsSection>
  );
}
