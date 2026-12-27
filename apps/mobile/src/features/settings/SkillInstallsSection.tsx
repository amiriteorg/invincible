/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md) */
// Skills installed once for every agent on an environment (apps/server/src/fork/skillInstaller.ts). A skill's name and
// description come from its source, so they're shown as plain text.
import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { InstalledSkill } from "@t3tools/contracts/skillInstalls";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";

const failureText = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

const kept = ({ folders }: InstalledSkill) =>
  folders
    .filter((folder) => folder.state !== "installed")
    .map(({ agents, state }) =>
      state === "conflict" ? `${agents}: your own skill of this name kept` : `${agents}: not there`,
    );

export function SkillInstallsSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const canManage = useAtomValue(serverEnvironment.listSkillInstalls.permissionAtom(environmentId));
  const listSkills = useAtomCommand(serverEnvironment.listSkillInstalls, { reportFailure: false });
  const installSkills = useAtomCommand(serverEnvironment.installSkills, { reportFailure: false });
  const updateSkill = useAtomCommand(serverEnvironment.updateSkillInstall, {
    reportFailure: false,
  });
  const removeSkill = useAtomCommand(serverEnvironment.removeSkillInstall, {
    reportFailure: false,
  });
  const [skills, setSkills] = useState<ReadonlyArray<InstalledSkill> | null>(null);
  const [busy, setBusy] = useState(false);

  const failed = (result: AsyncResult.Failure<unknown, unknown>) => {
    if (!isAtomCommandInterrupted(result))
      void Dialog.alert("Skills", failureText(squashAtomCommandFailure(result)));
  };
  const merge = (changed: ReadonlyArray<InstalledSkill>) =>
    setSkills((was) =>
      [
        ...(was ?? []).filter((skill) => !changed.some((one) => one.name === skill.name)),
        ...changed,
      ].sort((a, b) => (a.name < b.name ? -1 : 1)),
    );

  const read = useEffectEvent((_environmentId: EnvironmentId) => {
    void listSkills({ environmentId, input: {} }).then((result) => {
      if (AsyncResult.isFailure(result)) return;
      setSkills(result.value.skills);
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installed skills are read through a guarded command, not a query: once when the screen opens for this environment
  useEffect(() => {
    if (canManage) read(environmentId);
  }, [canManage, environmentId]);

  const install = (value: string) => {
    const location = value.trim();
    if (location === "") return;
    setBusy(true);
    void installSkills({ environmentId, input: { location } }).then((result) => {
      setBusy(false);
      if (AsyncResult.isFailure(result)) return failed(result);
      merge(result.value.skills);
    });
  };

  const update = (skill: InstalledSkill) => {
    setBusy(true);
    void updateSkill({ environmentId, input: { name: skill.name } }).then((result) => {
      setBusy(false);
      if (AsyncResult.isFailure(result)) return failed(result);
      merge([result.value.skill]);
    });
  };

  const remove = (skill: InstalledSkill) => {
    setBusy(true);
    void removeSkill({ environmentId, input: { name: skill.name } }).then((result) => {
      setBusy(false);
      if (AsyncResult.isFailure(result)) return failed(result);
      setSkills((was) => (was ?? []).filter((one) => one.name !== skill.name));
    });
  };

  const add = () =>
    void Dialog.prompt({
      title: "Install a skill",
      message: "A git URL, a GitHub link to a folder, or a folder on this environment.",
      placeholder: "https://github.com/…",
      initialValue: "",
      confirmText: "Install",
      onConfirm: install,
    });

  if (!canManage || skills === null) return null;
  return (
    <SettingsSection
      title="Skills"
      footer="Installed once, copied into each agent's own skills folder. Kiro, Muse and ACP registry agents aren't covered."
    >
      {skills.map((skill) => (
        <ListRowLayout
          key={skill.name}
          label={skill.name}
          description={skill.description}
          meta={
            <Text textRole="footnote" className="text-foreground-muted">
              {[
                skill.source.location,
                formatRelativeTimeLabel(skill.installedAt, mSource),
                ...kept(skill),
              ].join(" · ")}
            </Text>
          }
          accessory={
            <View className="flex-row gap-2">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Update ${skill.name} from its source`}
                disabled={busy}
                onPress={() => update(skill)}
                className="rounded-full border border-border bg-card px-3 py-1.5 disabled:opacity-40"
              >
                <Text className="font-t3-medium text-xs">Update</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${skill.name}`}
                disabled={busy}
                onPress={() => remove(skill)}
                className="rounded-full border border-border bg-card px-3 py-1.5 disabled:opacity-40"
              >
                <Text className="font-t3-medium text-xs text-danger-foreground">Remove</Text>
              </Pressable>
            </View>
          }
        />
      ))}
      <ListActionRow icon="plus" label="Install a skill" disabled={busy} onPress={add} />
    </SettingsSection>
  );
}
