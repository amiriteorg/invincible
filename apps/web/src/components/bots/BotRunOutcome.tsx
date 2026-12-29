/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { botOfRun, botOutcome } from "@t3tools/client-runtime/bot-run-end";
import { botTitle } from "@t3tools/client-runtime/bot-sides";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowRun } from "@t3tools/contracts/workflow";
import { ArrowUpRightIcon } from "lucide-react";

import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { useWorkflowThreadOpen } from "../workflows/useWorkflowThreadOpen";
import type { WorkflowThreadTarget } from "../workflows/WorkflowRunFeed";
import { BotAvatar } from "./BotAvatar";

/** Whose task a bot's run is, where another run shows its workflow. */
export function BotRunName({ run }: { readonly run: WorkflowRun }) {
  const name = botOfRun(run) ?? "bot";
  return (
    <>
      <BotAvatar name={name} size="xs" />
      <span>{botTitle(name)}</span>
    </>
  );
}

function WorkButton({
  environmentId,
  thread,
  ended,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly thread: WorkflowThreadTarget;
  readonly ended: boolean;
  readonly onOpen: (thread: WorkflowThreadTarget) => void;
}) {
  const { open } = useWorkflowThreadOpen(
    environmentId,
    EnvironmentId.make(thread.environmentId ?? environmentId),
  );
  if (open === "unavailable") return null;
  return (
    <Button size="sm" variant="outline" onClick={() => onOpen(thread)}>
      {ended ? "Read its work" : "Watch it work"}
      <ArrowUpRightIcon />
    </Button>
  );
}

/** A bot's task by what it came to; the steps it took show under it once asked for. */
export function BotRunOutcome({
  environmentId,
  run,
  asking,
  work,
  onOpenWork,
  stepsShown,
  onStepsShown,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRun;
  /** A question of its own waits on the owner, above this. */
  readonly asking: boolean;
  /** The thread it works in. */
  readonly work: WorkflowThreadTarget | null;
  readonly onOpenWork: (thread: WorkflowThreadTarget) => void;
  readonly stepsShown: boolean;
  readonly onStepsShown: (shown: boolean) => void;
}) {
  const ended = run.endedAt !== null;
  const outcome = botOutcome(run);
  const said = outcome === null ? (ended ? run.detail : null) : outcome.said;
  const facts = outcome?.facts ?? [];
  return (
    <div className="mt-4 flex flex-col gap-4 border-t border-border pt-4">
      {said !== null ? (
        <ChatMarkdown text={said} cwd={undefined} className="max-w-3xl text-sm" />
      ) : ended || asking ? null : (
        <p className="text-sm text-muted-foreground" role="status">
          Working on it.
        </p>
      )}
      {facts.length === 0 ? null : (
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
          {facts.map(({ label, value, url }) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="break-words">
                {url === null ? (
                  value
                ) : (
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-2 hover:text-muted-foreground"
                  >
                    {value}
                  </a>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex flex-wrap gap-2">
        {work === null ? null : (
          <WorkButton
            environmentId={environmentId}
            thread={work}
            ended={ended}
            onOpen={onOpenWork}
          />
        )}
        <Button
          size="sm"
          variant="ghost-muted"
          aria-expanded={stepsShown}
          onClick={() => onStepsShown(!stepsShown)}
        >
          {stepsShown ? "Hide steps" : "Show steps"}
        </Button>
      </div>
    </div>
  );
}
