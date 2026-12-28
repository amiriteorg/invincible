/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { BOT_STARTERS, type BotStarter } from "@t3tools/client-runtime/bots";
import {
  BookOpenTextIcon,
  BugIcon,
  FlaskConicalIcon,
  ListOrderedIcon,
  type LucideIcon,
  MapIcon,
  MegaphoneIcon,
  PackageCheckIcon,
  ScanSearchIcon,
  ShieldCheckIcon,
  SunriseIcon,
  BotIcon,
} from "lucide-react";
import { useId } from "react";

const ICONS: Readonly<Record<string, LucideIcon>> = {
  guide: MapIcon,
  fix: BugIcon,
  review: ScanSearchIcon,
  tests: FlaskConicalIcon,
  docs: BookOpenTextIcon,
  deps: PackageCheckIcon,
  security: ShieldCheckIcon,
  triage: ListOrderedIcon,
  release: MegaphoneIcon,
  brief: SunriseIcon,
};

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
  const Icon = ICONS[starter.name] ?? BotIcon;
  return (
    <button
      type="button"
      aria-label={starter.title}
      aria-describedby={blurbId}
      disabled={disabled || added}
      onClick={onPick}
      className="flex cursor-pointer items-start gap-3 rounded-xl border bg-card p-3 text-left outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-60 disabled:hover:bg-card"
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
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

/** Ready-made bots. Picking one opens the bot form filled in; nothing is saved until its Save. */
export function BotStarters({
  taken,
  disabled,
  onPick,
}: {
  /** The project's bots: a starter whose name one has is there already. */
  readonly taken: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onPick: (starter: BotStarter) => void;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Ready-made bots</h3>
        <p className="text-xs text-muted-foreground">
          Pick one, check what it's told and what it may spend, and save.
        </p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {BOT_STARTERS.map((starter) => (
          <StarterCard
            key={starter.name}
            starter={starter}
            added={taken.has(starter.name)}
            disabled={disabled}
            onPick={() => onPick(starter)}
          />
        ))}
      </div>
    </section>
  );
}
