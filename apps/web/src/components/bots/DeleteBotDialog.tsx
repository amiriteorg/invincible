/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

/** Asks before a bot is deleted, and says what goes with it. */
export function DeleteBotDialog({
  environmentId,
  project,
  name,
  onClose,
  onDeleted,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: string;
  readonly name: string;
  readonly onClose: () => void;
  readonly onDeleted: () => void;
}) {
  const deleteBot = useAtomCommand(serverEnvironment.deleteBot);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    if (deleting) return;
    setError(null);
    setDeleting(true);
    const result = await deleteBot({ environmentId, input: { project, name } });
    setDeleting(false);
    if (AsyncResult.isFailure(result)) {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : String(failure));
      return;
    }
    onClose();
    onDeleted();
  };
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !deleting) onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{`Delete @${name}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            This removes what it&apos;s told, what it noted and its routines. Its chat moves to
            Settings → Archived. A task it has running isn&apos;t stopped; stop it first if it
            should be.
          </AlertDialogDescription>
          {error === null ? null : (
            <Alert variant="error" size="compact">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={deleting} />}>
            Cancel
          </AlertDialogClose>
          <Button variant="destructive" disabled={deleting} onClick={() => void confirm()}>
            {deleting ? "Deleting…" : "Delete bot"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
