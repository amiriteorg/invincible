/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { useState } from "react";

import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { WorkflowsScreen } from "../workflows/WorkflowsScreen";
import { BotsHome } from "./BotsHome";

const VIEWS = [
  { value: "bots", label: "Bots" },
  { value: "runs", label: "Runs" },
] as const;

/** The Bots tab: the bots, and beside them every workflow run, a bot's tasks among them. */
export function BotsTab() {
  const [view, setView] = useState<(typeof VIEWS)[number]["value"]>("bots");
  const picker = <SegmentedControl options={VIEWS} selected={view} onSelect={setView} role="tab" />;
  return view === "bots" ? <BotsHome header={picker} /> : <WorkflowsScreen header={picker} />;
}
