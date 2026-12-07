import { DpopProof, ManagedRelay } from "@t3tools/client-runtime/relay";
import { RelayMobileClientId } from "@t3tools/contracts/relay";
import * as Layer from "effect/Layer";

import * as OwnRelay from "../../fork/ownRelay";
import { loadOrCreateProofKey } from "./dpop";
import { managedRelayAccessTokenStore } from "./managedRelayTokenStore";

const layerRelayDpopSigner = DpopProof.layerSigner({
  keyStore: "expo-secure-store",
  loadOrCreateKey: loadOrCreateProofKey(),
});

export const layer = (relayUrl: string) =>
  OwnRelay.layer.pipe(
    Layer.provide(
      ManagedRelay.layer({
        relayUrl,
        clientId: RelayMobileClientId,
        accessTokenStore: managedRelayAccessTokenStore,
      }),
    ),
    Layer.provideMerge(layerRelayDpopSigner),
  );
