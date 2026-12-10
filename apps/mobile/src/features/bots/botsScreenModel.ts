import type { BotsListResult } from "@t3tools/contracts";

export type BotsScreenState =
  | { readonly kind: "loading" }
  | { readonly kind: "offline" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "workflowsOff" }
  | { readonly kind: "unregistered"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly list: BotsListResult;
      readonly readOnly: boolean;
      readonly offline: boolean;
      readonly roomCanOpen: boolean;
      readonly canSend: boolean;
    };

/**
 * What the phone's Bots screen shows for `bots.list` as it stands. A server older than the Bots RPC refuses the
 * method (its auth layer has no scope for it, or routing has no handler), which no retry fixes, so it reads as
 * unsupported rather than an error. While the environment is
 * disconnected the last list stays, but nothing that needs the server is offered.
 */
export function botsScreenState(input: {
  readonly data: BotsListResult | null;
  readonly error: string | null;
  readonly isPending: boolean;
  readonly canOperate: boolean;
  readonly connected: boolean;
}): BotsScreenState {
  if (input.data === null) {
    if (!input.connected) return { kind: "offline" };
    if (input.error !== null) {
      return /Unknown request tag|RPC method bots\.list has no declared authorization scope/u.test(
        input.error,
      )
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
    offline: !input.connected,
    roomCanOpen:
      input.canOperate &&
      input.connected &&
      list.room === null &&
      list.roomClaimedBy === null &&
      list.roomWorkflowRegistered,
    canSend:
      input.canOperate && input.connected && list.room !== null && list.roomWorkflowRegistered,
  };
}
