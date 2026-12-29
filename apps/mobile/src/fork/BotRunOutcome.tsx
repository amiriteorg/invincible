/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md) */
import { botOfRun, botOutcome } from "@t3tools/client-runtime/bot-run-end";
import { botTitle } from "@t3tools/client-runtime/bot-sides";
import type { WorkflowRun } from "@t3tools/contracts/workflow";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";
import { BotAvatar } from "../features/bots/BotAvatar";
import { plain } from "../features/workflows/WorkflowStepCard";
import { tryOpenExternalUrl } from "../lib/openExternalUrl";

/** Whose task a run is, where another run shows its workflow. */
export const runOwner = (run: WorkflowRun): string => {
  const bot = botOfRun(run);
  return bot === null ? run.workflow : botTitle(bot);
};

/** The bot's own mark on its task; `children` marks any other run. */
export function RunMark(props: { readonly run: WorkflowRun; readonly children: ReactNode }) {
  const bot = botOfRun(props.run);
  return bot === null ? props.children : <BotAvatar name={bot} size={18} />;
}

/** A bot's task by what it came to; the steps it took show under it once asked for. */
export function BotRunOutcome(props: {
  readonly run: WorkflowRun;
  /** A question of its own waits on the owner, above this. */
  readonly asking: boolean;
  /** Null where this device can't open the thread it works in. */
  readonly onOpenWork: (() => void) | null;
  readonly stepsShown: boolean;
  readonly onStepsShown: (shown: boolean) => void;
}) {
  const { run, asking, onOpenWork, stepsShown, onStepsShown } = props;
  const ended = run.endedAt !== null;
  const outcome = botOutcome(run);
  const said = outcome === null ? (ended ? run.detail : null) : outcome.said;
  return (
    <View className="gap-3 border-t border-border px-1 pt-3">
      {said !== null ? (
        <Text selectable className="text-base text-foreground">
          {plain(said)}
        </Text>
      ) : ended || asking ? null : (
        <Text className="text-sm text-foreground-muted">Working on it.</Text>
      )}
      {(outcome?.facts ?? []).map(({ label, value, url }) => (
        <Pressable
          key={label}
          accessibilityRole={url === null ? "text" : "link"}
          disabled={url === null}
          onPress={url === null ? undefined : () => void tryOpenExternalUrl(url)}
          className="gap-0.5 active:opacity-60"
        >
          <Text className="text-xs text-foreground-muted">{label}</Text>
          <Text className={url === null ? "text-sm text-foreground" : "text-sm text-primary"}>
            {value}
          </Text>
        </Pressable>
      ))}
      {onOpenWork === null ? null : (
        <Button
          label={ended ? "Read its work" : "Watch it work"}
          tone="secondary"
          onPress={onOpenWork}
        />
      )}
      <Button
        label={stepsShown ? "Hide steps" : "Show steps"}
        tone="text"
        onPress={() => onStepsShown(!stepsShown)}
      />
    </View>
  );
}
