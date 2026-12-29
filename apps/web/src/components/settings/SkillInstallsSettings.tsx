/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md) */
// Settings → Tools › Skills: skills installed once for every agent on a server (apps/server/src/fork/skillInstaller.ts).
// A skill's name and description come from its source, so they're shown as plain text.
import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { InstalledSkill, SkillInstallFolder } from "@t3tools/contracts/skillInstalls";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react";
import { DownloadIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useEffectEvent, useState, type FormEvent } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const failureText = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

const sourceLabel = ({ source }: InstalledSkill) =>
  [source.location, source.ref, source.subpath].filter((part) => part !== undefined).join(" · ");

/** Where the skill is, and where a same-named skill of the user's own was kept instead. */
const foldersLabel = ({ folders }: InstalledSkill) =>
  folders
    .map(({ agents, state }) =>
      state === "installed"
        ? agents
        : state === "conflict"
          ? `${agents}: your own skill of this name kept`
          : `${agents}: not there`,
    )
    .join(" · ");

export function SkillInstallsSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const canManage = useAtomValue(serverEnvironment.listSkillInstalls.permissionAtom(environmentId));
  const listSkills = useAtomCommand(serverEnvironment.listSkillInstalls, { reportFailure: false });
  const installSkills = useAtomCommand(serverEnvironment.installSkills, { reportFailure: false });
  const updateSkill = useAtomCommand(serverEnvironment.updateSkillInstall, {
    reportFailure: false,
  });
  const removeSkill = useAtomCommand(serverEnvironment.removeSkillInstall, {
    reportFailure: false,
  });
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [skills, setSkills] = useState<ReadonlyArray<InstalledSkill> | null>(null);
  const [folders, setFolders] = useState<ReadonlyArray<SkillInstallFolder>>([]);
  const [location, setLocation] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const read = useEffectEvent((_environmentId: EnvironmentId) => {
    void listSkills({ environmentId, input: {} }).then((result) => {
      if (AsyncResult.isFailure(result)) {
        if (!isAtomCommandInterrupted(result))
          setError(failureText(squashAtomCommandFailure(result)));
        return;
      }
      setError(null);
      setSkills(result.value.skills);
      setFolders(result.value.folders);
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installed skills are read through a guarded command, not a query: once when the section opens for this environment
  useEffect(() => {
    if (canManage) read(environmentId);
  }, [canManage, environmentId]);

  const merge = (changed: ReadonlyArray<InstalledSkill>) =>
    setSkills((was) =>
      [
        ...(was ?? []).filter((skill) => !changed.some((one) => one.name === skill.name)),
        ...changed,
      ].toSorted((a, b) => (a.name < b.name ? -1 : 1)),
    );

  const install = (event: FormEvent) => {
    event.preventDefault();
    const text = location.trim();
    if (text === "" || busy !== null) return;
    setBusy("install");
    void installSkills({ environmentId, input: { location: text } }).then((result) => {
      setBusy(null);
      if (AsyncResult.isFailure(result)) {
        if (!isAtomCommandInterrupted(result))
          setError(failureText(squashAtomCommandFailure(result)));
        return;
      }
      setError(null);
      setLocation("");
      merge(result.value.skills);
    });
  };

  const update = (skill: InstalledSkill) => {
    if (busy !== null) return;
    setBusy(skill.name);
    void updateSkill({ environmentId, input: { name: skill.name } }).then((result) => {
      setBusy(null);
      if (AsyncResult.isFailure(result)) {
        if (!isAtomCommandInterrupted(result))
          setError(failureText(squashAtomCommandFailure(result)));
        return;
      }
      setError(null);
      merge([result.value.skill]);
    });
  };

  const remove = (skill: InstalledSkill) => {
    if (busy !== null) return;
    setBusy(skill.name);
    void removeSkill({ environmentId, input: { name: skill.name } }).then((result) => {
      setBusy(null);
      if (AsyncResult.isFailure(result)) {
        if (!isAtomCommandInterrupted(result))
          setError(failureText(squashAtomCommandFailure(result)));
        return;
      }
      setError(null);
      setSkills((was) => (was ?? []).filter((one) => one.name !== skill.name));
    });
  };

  if (!canManage) return null;
  return (
    <SettingsSection
      id="installed-skills"
      title="Skills"
      description="Install a skill once and Invincible copies it into each agent's own skills folder. Kiro, Muse and ACP registry agents aren't covered."
    >
      {skills === null ? null : skills.length === 0 ? (
        <p className="px-3 py-2 text-base text-muted-foreground sm:px-4 sm:text-sm">
          No skills installed here yet.
        </p>
      ) : (
        skills.map((skill) => (
          <SettingsRow
            key={skill.name}
            className="py-2"
            title={
              <span className="flex min-w-0 flex-col">
                <span className="font-medium">{skill.name}</span>
                <span className="min-w-0 break-words text-muted-foreground">
                  {skill.description}
                </span>
              </span>
            }
            description={
              <span className="flex min-w-0 flex-col break-all">
                <span>
                  {sourceLabel(skill)} ·{" "}
                  {formatRelativeTimeLabel(skill.installedAt, mSource, nowMs)}
                </span>
                <span>{foldersLabel(skill)}</span>
              </span>
            }
            control={
              <span className="flex items-center gap-1">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy !== null}
                  aria-label={`Update ${skill.name} from its source`}
                  onClick={() => update(skill)}
                >
                  <RefreshCwIcon className="size-3.5" />
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy !== null}
                  aria-label={`Remove ${skill.name}`}
                  onClick={() => remove(skill)}
                >
                  <Trash2Icon className="size-3.5" />
                </Button>
              </span>
            }
          />
        ))
      )}
      <form className="flex items-center gap-2 px-3 py-2 sm:px-4" onSubmit={install}>
        <Input
          size="sm"
          className="min-w-0 flex-1"
          aria-label="Skill source"
          placeholder="Git URL, GitHub folder link, or a folder on this server"
          value={location}
          onChange={(event) => setLocation(event.currentTarget.value)}
        />
        <Button
          size="sm"
          variant="outline"
          type="submit"
          disabled={busy !== null || location.trim() === ""}
        >
          <DownloadIcon className="size-3.5" />
          {busy === "install" ? "Installing…" : "Install"}
        </Button>
      </form>
      {folders.length === 0 ? null : (
        <p className="px-3 pb-2 text-xs text-muted-foreground sm:px-4">
          Copies go to{" "}
          {folders.map((folder, index) => (
            <span key={folder.directory}>
              {index === 0 ? "" : "; "}
              <code className="break-all">{folder.directory}</code> ({folder.agents})
            </span>
          ))}
          .
        </p>
      )}
      {error === null ? null : (
        <p className="px-3 py-2 text-sm text-destructive sm:px-4" role="alert">
          {error}
        </p>
      )}
    </SettingsSection>
  );
}
