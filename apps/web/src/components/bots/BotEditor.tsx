import { useAtomValue } from "@effect/atom-react";
import type { BotStarter } from "@t3tools/client-runtime/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { BotFormDialog } from "./BotFormDialog";
import { DeleteBotDialog } from "./DeleteBotDialog";

/** The form for one bot, over whichever page asks for it. */
export function BotEditor({
  environmentId,
  project,
  name,
  starter,
  onClose,
  onSaved,
  onDeleted = onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: string;
  /** The bot to edit; a new one is added without it. */
  readonly name?: string | undefined;
  readonly starter?: BotStarter | undefined;
  readonly onClose: () => void;
  readonly onSaved: (name: string) => void;
  /** Where to go once it is deleted: closing the form will do, but not on the bot's own page. */
  readonly onDeleted?: (() => void) | undefined;
}) {
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const list = useEnvironmentQuery(
    serverEnvironment.botsList({ environmentId, input: { project } }),
  );
  const item = name === undefined ? undefined : list.data?.bots.find((bot) => bot.name === name);
  // The bot as it was when the form opened: a change made elsewhere is refused at Save, never swapped in mid-edit.
  const [opened, setOpened] = useState<typeof item>(undefined);
  const [staleRevision, setStaleRevision] = useState<string | undefined>(undefined);
  const [deleting, setDeleting] = useState(false);
  if (opened === undefined && item?.record != null && item.revision !== staleRevision) {
    setOpened(item);
  }
  if (list.data === null || (name !== undefined && opened === undefined)) return null;
  if (deleting && name !== undefined) {
    return (
      <DeleteBotDialog
        environmentId={environmentId}
        project={project}
        name={name}
        onClose={() => setDeleting(false)}
        onDeleted={() => {
          list.refresh();
          onDeleted();
        }}
      />
    );
  }
  return (
    <BotFormDialog
      key={opened?.revision ?? "new"}
      environmentId={environmentId}
      project={project}
      personal={list.data.personal === true}
      countsChats={list.data.countsChats === true}
      providers={providers}
      ceilingInstanceIds={list.data.ceilingInstanceIds}
      existing={opened?.record ?? null}
      existingRevision={opened?.revision}
      starter={starter === undefined ? undefined : { bot: starter, servers: {}, hasRemote: false }}
      onClose={onClose}
      onSaved={(saved) => {
        list.refresh();
        onSaved(saved);
      }}
      onDelete={() => setDeleting(true)}
      onReload={
        opened === undefined
          ? undefined
          : () => {
              setStaleRevision(opened.revision);
              setOpened(undefined);
              list.refresh();
            }
      }
    />
  );
}
