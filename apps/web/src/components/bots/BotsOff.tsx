/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md) */
import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { BotIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";

/**
 * In place of a project's bots while its server's workflows, which run them, are off: they turn on from here. The
 * owner's own bots need none, so on the page that has them too (`besideOwn`) it speaks of the projects' only.
 */
export function BotsOff({
  environmentId,
  besideOwn = false,
  onTurnedOn,
}: {
  readonly environmentId: EnvironmentId;
  readonly besideOwn?: boolean;
  readonly onTurnedOn: () => void;
}) {
  const server =
    useEnvironments().environments.find((known) => known.environmentId === environmentId)?.label ??
    "this server";
  const canWriteSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const policy = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.managedPolicy;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [turningOn, setTurningOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const managedBy = isManagedSettingPath(policy, "workflowsEnabled")
    ? (policy?.organization ?? "your organization")
    : null;

  const turnOn = async () => {
    setTurningOn(true);
    setError(null);
    const result = await updateSettings({
      environmentId,
      input: { patch: { workflowsEnabled: true } },
    });
    setTurningOn(false);
    if (AsyncResult.isFailure(result)) {
      setError(thrownErrorMessage(squashAtomCommandFailure(result)) ?? "Could not turn on bots.");
    } else {
      onTurnedOn();
    }
  };

  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <BotIcon />
        </EmptyMedia>
        <EmptyTitle>
          {besideOwn ? "Bots for your code" : "Bots"} are off on {server}
        </EmptyTitle>
        <EmptyDescription>
          {managedBy !== null
            ? `Bots run on workflows, which ${managedBy} manages. They can't be turned on here.`
            : canWriteSettings
              ? besideOwn
                ? "A project's bots take tasks on its code, each in a checkout of its own and within the spending cap you set. Turning them on turns on workflows, which run them. Your own bots work without."
                : "A bot is an agent with a name and instructions. Message it in its project's room, or have it run on a schedule. Turning bots on turns on workflows, which run them."
              : "Bots run on workflows, and this connection can't change this server's settings to turn them on."}
        </EmptyDescription>
      </EmptyHeader>
      {managedBy === null && canWriteSettings ? (
        <EmptyContent>
          <Button disabled={turningOn} onClick={() => void turnOn()}>
            {turningOn ? "Turning on…" : "Turn on bots"}
          </Button>
          {error === null ? null : (
            <p role="alert" className="text-sm text-destructive-foreground">
              {error}
            </p>
          )}
        </EmptyContent>
      ) : null}
    </Empty>
  );
}
