import type { BotsListResult } from "@t3tools/contracts";

export type BotsScreenState =
  | { readonly kind: "loading" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "workflowsOff" }
  | { readonly kind: "unregistered"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly list: BotsListResult;
      readonly readOnly: boolean;
      readonly roomCanOpen: boolean;
      readonly canSend: boolean;
    };

/**
 * What the phone's Bots screen shows for `bots.list` as it stands. A server older than the Bots RPC answers with an
 * unknown request tag, which no retry fixes, so it reads as unsupported rather than an error.
 */
export function botsScreenState(input: {
  readonly data: BotsListResult | null;
  readonly error: string | null;
  readonly isPending: boolean;
  readonly canOperate: boolean;
}): BotsScreenState {
  if (input.data === null) {
    if (input.error !== null) {
      return /Unknown request tag/u.test(input.error)
        ? { kind: "unsupported" }
        : { kind: "error", message: input.error };
    }
    return { kind: "loading" };
  }
  const list = input.data;
  if (list.unregistered !== undefined) return { kind: "unregistered", message: list.unregistered };
  if (!list.workflowsEnabled) return { kind: "workflowsOff" };
  return {
    kind: "ready",
    list,
    readOnly: !input.canOperate,
    roomCanOpen:
      input.canOperate &&
      list.room === null &&
      list.roomClaimedBy === null &&
      list.roomWorkflowRegistered,
    canSend: input.canOperate && list.room !== null && list.roomWorkflowRegistered,
  };
}
