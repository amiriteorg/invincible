/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md) */
// A thread's critic: a second model reviews each finished turn and can send it back to the agent
// (apps/server/src/fork/turnCritic.ts). Its verdicts show in the thread as notices.
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TurnCriticState } from "@t3tools/contracts/turnCritic";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useState } from "react";

import { useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { DialogWindow } from "../DialogWindow";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { turnCriticDialog } from "./turnCriticDialogState";

const AUTOMATIC = "automatic";
const ROUNDS = ["1", "2", "3", "4", "5"] as const;
const failureText = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function TurnCriticDialogHost() {
  const request = useAtomValue(turnCriticDialog.atom);
  if (request === null) return null;
  const close = () => turnCriticDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <TurnCriticDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

function TurnCriticDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const { environmentId, threadId } = threadRef;
  const getCritic = useAtomCommand(serverEnvironment.getTurnCritic, { reportFailure: false });
  const setCritic = useAtomCommand(serverEnvironment.setTurnCritic, { reportFailure: false });
  const clearCritic = useAtomCommand(serverEnvironment.clearTurnCritic, { reportFailure: false });
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const [critic, setCriticState] = useState<TurnCriticState | null | undefined>(undefined);
  const [goal, setGoal] = useState("");
  const [model, setModel] = useState(AUTOMATIC);
  const [rounds, setRounds] = useState("3");
  const [skip, setSkip] = useState("");
  const [learn, setLearn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const models = providers
    .filter(
      (provider) =>
        provider.enabled && provider.installed && provider.supportsTextGeneration !== false,
    )
    .flatMap((provider) =>
      provider.models
        .filter((candidate) => candidate.supportsTextGeneration !== false)
        .map((candidate) => ({
          value: JSON.stringify([provider.instanceId, candidate.slug]),
          label: `${provider.displayName ?? provider.instanceId} · ${candidate.name}`,
        })),
    );
  const modelLabel =
    model === AUTOMATIC
      ? "Another vendor's, picked for each turn"
      : (models.find((option) => option.value === model)?.label ??
        (JSON.parse(model) as [string, string])[1]);

  const read = useEffectEvent((thread: ScopedThreadRef) => {
    void getCritic({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId },
    }).then((result) => {
      if (AsyncResult.isFailure(result)) {
        if (!isAtomCommandInterrupted(result))
          setError(failureText(squashAtomCommandFailure(result)));
        setCriticState(null);
        return;
      }
      const state = result.value.critic;
      setCriticState(state);
      if (state === null) return;
      setGoal(state.config.goal);
      setRounds(String(state.config.maxRounds));
      setSkip((state.config.skipPaths ?? []).join(", "));
      setLearn(state.config.learn === true);
      setModel(
        state.config.model === null
          ? AUTOMATIC
          : JSON.stringify([state.config.model.instanceId, state.config.model.model]),
      );
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the critic is read through a command, not a query: once when the dialog opens for this thread
  useEffect(() => read(threadRef), [threadRef]);

  const save = () => {
    if (busy) return;
    setBusy(true);
    const [instanceId, slug] =
      model === AUTOMATIC ? [null, null] : (JSON.parse(model) as [string, string]);
    const selection: ModelSelection | null =
      instanceId === null ? null : { instanceId: ProviderInstanceId.make(instanceId), model: slug };
    const skipPaths = skip
      .split(",")
      .map((path) => path.trim())
      .filter((path) => path !== "");
    void setCritic({
      environmentId,
      input: {
        threadId,
        config: {
          goal: goal.trim(),
          maxRounds: Number(rounds),
          model: selection,
          ...(skipPaths.length === 0 ? {} : { skipPaths }),
          ...(learn ? { learn } : {}),
        },
      },
    }).then((result) => {
      setBusy(false);
      if (AsyncResult.isFailure(result)) {
        if (!isAtomCommandInterrupted(result))
          setError(failureText(squashAtomCommandFailure(result)));
        return;
      }
      onClose();
    });
  };

  const turnOff = () => {
    if (busy) return;
    setBusy(true);
    void clearCritic({ environmentId, input: { threadId } }).then((result) => {
      setBusy(false);
      if (AsyncResult.isFailure(result)) {
        if (!isAtomCommandInterrupted(result))
          setError(failureText(squashAtomCommandFailure(result)));
        return;
      }
      onClose();
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Critic</DialogTitle>
          <DialogDescription>
            After each finished turn, a second model reviews the request, the agent&apos;s reply and
            the changes. When the work falls short, it sends the agent back with feedback. Its
            verdicts appear in the thread.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            {critic !== undefined && critic !== null && critic.rounds > 0 ? (
              <p className="text-muted-foreground text-sm">
                Sent back {critic.rounds} of {critic.config.maxRounds}{" "}
                {critic.config.maxRounds === 1 ? "time" : "times"} since your last message.
              </p>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="turn-critic-goal">What done means (optional)</Label>
              <Textarea
                id="turn-critic-goal"
                value={goal}
                maxLength={2000}
                placeholder="For example: all tests in packages/api pass, and the README says how to run them"
                onChange={(event) => setGoal(event.currentTarget.value)}
                disabled={critic === undefined || busy}
              />
            </div>
            <div className="grid gap-1.5">
              <Label>Reviewing model</Label>
              <Select
                value={model}
                onValueChange={(value) => {
                  if (value !== null) setModel(value);
                }}
                disabled={critic === undefined || busy}
              >
                <SelectTrigger aria-label="Reviewing model">
                  <SelectValue>{modelLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={AUTOMATIC}>
                    Another vendor&apos;s, picked for each turn
                  </SelectItem>
                  {models.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label>Times it may send the agent back per message</Label>
              <Select
                value={rounds}
                onValueChange={(value) => {
                  if (value !== null) setRounds(value);
                }}
                disabled={critic === undefined || busy}
              >
                <SelectTrigger aria-label="Times it may send the agent back per message">
                  <SelectValue>{rounds}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {ROUNDS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {value}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="turn-critic-skip">Folders Alchemi skips (optional)</Label>
              <Input
                id="turn-critic-skip"
                value={skip}
                placeholder="vendor, src/schema.gen.ts"
                onChange={(event) => setSkip(event.currentTarget.value)}
                disabled={critic === undefined || busy}
              />
              <p className="text-muted-foreground text-xs">
                With Alchemi installed on the agent&apos;s machine, its static checks of each turn
                go to the critic too.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="turn-critic-learn"
                checked={learn}
                onCheckedChange={(checked) => setLearn(checked === true)}
                disabled={critic === undefined || busy}
              />
              <Label htmlFor="turn-critic-learn">
                Save lessons from corrected work to project memory
              </Label>
            </div>
            {error !== null ? (
              <p role="alert" className="text-destructive text-xs">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          {critic ? (
            <Button variant="outline" size="sm" onClick={turnOff} disabled={busy}>
              Turn off
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button size="sm" onClick={save} disabled={critic === undefined || busy}>
            {critic ? "Save" : "Turn on"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
