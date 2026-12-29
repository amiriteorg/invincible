/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { botStartersOf, type BotStarter, type BotStarterKind } from "@t3tools/client-runtime/bots";
import { useId } from "react";

import { BotAvatar } from "./BotAvatar";

function StarterCard({
  starter,
  added,
  disabled,
  onPick,
}: {
  readonly starter: BotStarter;
  readonly added: boolean;
  readonly disabled: boolean;
  readonly onPick: () => void;
}) {
  const blurbId = useId();
  return (
    <button
      type="button"
      aria-label={starter.title}
      aria-describedby={blurbId}
      disabled={disabled || added}
      onClick={onPick}
      className="flex cursor-pointer items-start gap-3 rounded-xl border bg-card p-3 text-left outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-60 disabled:hover:bg-card"
    >
      <BotAvatar name={starter.name} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">{starter.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {added ? "Added" : `@${starter.name}`}
          </span>
        </span>
        <span id={blurbId} className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
          {starter.blurb}
        </span>
      </span>
    </button>
  );
}

export function StarterGrid({
  starters,
  taken,
  disabled,
  onPick,
}: {
  readonly starters: ReadonlyArray<BotStarter>;
  /** The names in use: a starter whose name one has is there already. */
  readonly taken: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onPick: (starter: BotStarter) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {starters.map((starter) => (
        <StarterCard
          key={starter.name}
          starter={starter}
          added={taken.has(starter.name)}
          disabled={disabled}
          onPick={() => onPick(starter)}
        />
      ))}
    </div>
  );
}

/** Ready-made bots. Picking one opens the bot form filled in; nothing is saved until its Save. */
export function BotStarters({
  kind,
  taken,
  disabled,
  onPick,
}: {
  readonly kind: BotStarterKind;
  readonly taken: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onPick: (starter: BotStarter) => void;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Ready-made bots</h3>
        <p className="text-xs text-muted-foreground">
          {kind === "personal"
            ? "Pick one, check what it's told, and save."
            : "Pick one, check what it's told and what it may spend, and save."}
        </p>
      </div>
      <StarterGrid
        starters={botStartersOf(kind)}
        taken={taken}
        disabled={disabled}
        onPick={onPick}
      />
    </section>
  );
}
