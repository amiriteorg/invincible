import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { SecretProviderId, ServerSettingsPatch, type ServerSettings } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";

const decodePatch = Schema.decodeUnknownEffect(ServerSettingsPatch);

const layer = () =>
  ServerSettingsModule.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), { prefix: "secret-provider-secrets-test-" }),
      ),
    ),
  );

// Obviously fake: the shape of a machine account access token, none of its values.
const TOKEN =
  "0.00000000-0000-4000-8000-000000000000.fakefakefakefakefakefakefake00:ZmFrZWZha2VmYWtlZmFrZQ==";
const OTHER_TOKEN =
  "0.00000000-0000-4000-8000-000000000002.otherotherotherotherotherother0:ZmFrZWZha2VmYWtlZmFrZQ==";
const team = SecretProviderId.make("team");

const bitwarden = (config: Record<string, unknown>) => ({
  secretProviders: {
    team: { kind: "bitwarden_secrets_manager", label: "Team", config },
  },
});
const configOf = (settings: ServerSettings) =>
  settings.secretProviders[team]?.config as Record<string, unknown> | undefined;

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("secret provider configs", (it) => {
  it.effect(
    "keeps a Bitwarden access token in the secret store, never in the file or a client's copy",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const save = (patch: unknown) =>
          decodePatch(patch).pipe(Effect.flatMap(service.updateSettings));

        const saved = yield* save(
          bitwarden({ accessToken: TOKEN, serverUrl: "https://vault.bitwarden.eu" }),
        );
        assert.deepEqual(configOf(saved), {
          accessToken: TOKEN,
          serverUrl: "https://vault.bitwarden.eu",
        });
        assert.equal(configOf(yield* service.getSettings)?.accessToken, TOKEN);
        assert.notInclude(yield* fs.readFileString(config.settingsPath), TOKEN);

        for (const secretReferences of [true, false]) {
          const client = ServerSettingsModule.redactServerSettingsForClient(saved, {
            secretReferences,
          });
          assert.notInclude(JSON.stringify(client), TOKEN);
          assert.deepEqual(configOf(client), {
            accessToken: SECRET_REDACTED,
            serverUrl: "https://vault.bitwarden.eu",
          });
        }

        // A client sends back what it was shown: the stored token stays.
        const echoed = yield* save(
          bitwarden({ accessToken: SECRET_REDACTED, serverUrl: "https://vault.bitwarden.eu" }),
        );
        assert.equal(configOf(echoed)?.accessToken, TOKEN);

        const replaced = yield* save(
          bitwarden({ accessToken: OTHER_TOKEN, serverUrl: "https://vault.bitwarden.eu" }),
        );
        assert.equal(configOf(replaced)?.accessToken, OTHER_TOKEN);
        assert.notInclude(yield* fs.readFileString(config.settingsPath), OTHER_TOKEN);
      }).pipe(Effect.provide(layer())),
  );

  it.effect("drops a kept token when the server it is sent to changes", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const save = (patch: unknown) =>
        decodePatch(patch).pipe(Effect.flatMap(service.updateSettings));

      yield* save(bitwarden({ accessToken: TOKEN }));
      assert.equal(
        configOf(yield* save(bitwarden({ accessToken: SECRET_REDACTED })))?.accessToken,
        TOKEN,
      );
      const moved = yield* save(
        bitwarden({ accessToken: SECRET_REDACTED, serverUrl: "https://bitwarden.example.test" }),
      );
      assert.equal(configOf(moved)?.accessToken, "");
      assert.equal(configOf(moved)?.serverUrl, "https://bitwarden.example.test");

      // A token typed for the new server goes there.
      const typed = yield* save(
        bitwarden({ accessToken: OTHER_TOKEN, serverUrl: "https://bitwarden.example.test" }),
      );
      assert.equal(configOf(typed)?.accessToken, OTHER_TOKEN);
      // The same address spelled with a trailing slash is the same server.
      const same = yield* save(
        bitwarden({ accessToken: SECRET_REDACTED, serverUrl: "https://bitwarden.example.test/" }),
      );
      assert.equal(configOf(same)?.accessToken, OTHER_TOKEN);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("forgets the stored token when the provider is removed", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const save = (patch: unknown) =>
        decodePatch(patch).pipe(Effect.flatMap(service.updateSettings));

      yield* save(bitwarden({ accessToken: TOKEN }));
      yield* service.updateSettings({ secretProviders: { [team]: null } });
      assert.isUndefined((yield* service.getSettings).secretProviders[team]);
      // Added again under the same name, it does not get the old token back.
      const again = yield* save(bitwarden({ accessToken: SECRET_REDACTED }));
      assert.equal(configOf(again)?.accessToken, "");
    }).pipe(Effect.provide(layer())),
  );

  it.effect("leaves a 1Password provider's config as it was", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const saved = yield* decodePatch({
        secretProviders: {
          personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
        },
      }).pipe(Effect.flatMap(service.updateSettings));
      const client = ServerSettingsModule.redactServerSettingsForClient(saved, {
        secretReferences: true,
      });
      assert.deepEqual(client.secretProviders[SecretProviderId.make("personal")]?.config, {
        account: "my",
      });
    }).pipe(Effect.provide(layer())),
  );
});
