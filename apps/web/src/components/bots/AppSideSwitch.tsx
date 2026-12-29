/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { BotIcon, CodeXmlIcon } from "lucide-react";

import { ToggleGroup, Toggle } from "../ui/toggle-group";
import { useAppSide, useSwitchAppSide } from "./appSide";
import { useBotsEnvironmentIds, useBotsPulse } from "./botsEnvironments";

/** At the top of the sidebar: work on code, or your bots. Each side comes back where it was left. */
export function AppSideSwitch() {
  const side = useAppSide();
  const switchTo = useSwitchAppSide();
  const reachable = useBotsEnvironmentIds().length > 0;
  const pulse = useBotsPulse();
  if (!reachable && side === "code") return null;
  const waiting =
    pulse.needsYou > 0 ? `${pulse.needsYou} waiting for you` : pulse.unread ? "new answers" : null;
  return (
    <div className="shrink-0 px-(--sidebar-content-inset) pt-1 pb-1">
      <ToggleGroup
        aria-label="Side of the app"
        className="w-full"
        value={[side]}
        onValueChange={(next) =>
          switchTo(next[0] === "code" || next[0] === "bots" ? next[0] : side)
        }
      >
        <Toggle value="code" className="flex-1">
          <CodeXmlIcon className="size-3.5" />
          Code
        </Toggle>
        <Toggle
          value="bots"
          className="flex-1"
          aria-label={waiting === null ? "Bots" : `Bots: ${waiting}`}
        >
          <BotIcon className="size-3.5" />
          Bots
          {waiting === null ? null : (
            <span
              aria-hidden
              className={`size-1.5 rounded-full ${pulse.needsYou > 0 ? "bg-warning" : "bg-primary"}`}
            />
          )}
        </Toggle>
      </ToggleGroup>
    </div>
  );
}
