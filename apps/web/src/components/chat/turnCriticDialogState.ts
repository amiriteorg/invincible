// Fork: opens a thread's Critic dialog (TurnCriticDialog.tsx), kept apart so menus import no dialog UI.
import { createThreadDialog } from "./threadOverlayRetention";

export const turnCriticDialog = createThreadDialog("turn-critic:dialog-thread");
export const openTurnCriticDialog = turnCriticDialog.open;
