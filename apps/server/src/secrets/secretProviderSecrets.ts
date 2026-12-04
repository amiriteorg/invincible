// The credentials a secret provider's own config holds, such as Bitwarden's access token: a field
// its kind's config schema declares a secret setting is kept in the secret store like any other.
import { secretSettingsFields, type ServerSettings } from "@t3tools/contracts";
import * as Bitwarden from "@t3tools/secret-provider-bitwarden/shared/definition";
import { builtInSecretProviderDefinitions } from "@t3tools/secret-provider-definitions/registry";
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

type SecretProviders = ServerSettings["secretProviders"];
type SecretSlotName = (field: string, serverHost: string | null) => string;
type SecretFieldsMapper = (
  fields: Readonly<Record<string, unknown>>,
  secretFields: ReadonlyArray<string>,
  name: SecretSlotName,
) => Record<string, unknown>;
type Rebind = <T extends object>(
  entry: T,
  previous: object | null | undefined,
  secret: string,
  url: string,
) => T;

const secretFieldsByKind = new Map(
  builtInSecretProviderDefinitions.definitions.flatMap((definition) => {
    const schema = definition.configSchema as Schema.Top & {
      readonly fields?: Readonly<Record<string, Schema.Top>>;
    };
    const fields =
      schema.fields === undefined ? [] : secretSettingsFields({ fields: schema.fields });
    return fields.length === 0 ? [] : [[definition.kind as string, fields] as const];
  }),
);

/** Per kind, the config field holding a secret and the one naming where it is sent. */
const secretDestinations = new Map<string, readonly [secret: string, url: string]>([
  [Bitwarden.definition.kind, ["accessToken", "serverUrl"]],
]);

const encode = (value: string) => Buffer.from(value, "utf8").toString("base64url");

/** `providers` with the secret fields of each config mapped; configs without any as they are. */
export function mapSecretProviderSecrets(
  providers: SecretProviders,
  mapFields: SecretFieldsMapper,
): SecretProviders {
  return Object.fromEntries(
    Object.entries(providers).map(([id, entry]) => {
      const fields = secretFieldsByKind.get(entry.kind);
      if (fields === undefined || !Predicate.isObject(entry.config)) return [id, entry];
      const config = mapFields(
        entry.config as Readonly<Record<string, unknown>>,
        fields,
        (field, serverHost) =>
          `secret-provider-${encode(id)}-${encode(entry.kind)}-${encode(field)}` +
          (serverHost === null ? "" : `-${encode(serverHost)}`),
      );
      return [id, { ...entry, config }];
    }),
  ) as SecretProviders;
}

/** `next`'s providers with a kept secret cleared where the address it is sent to changed. */
export function withoutRedirectedSecretProviderSecrets(
  current: SecretProviders,
  next: SecretProviders,
  rebind: Rebind,
): SecretProviders {
  return Object.fromEntries(
    Object.entries(next).map(([id, entry]) => {
      const fields = secretDestinations.get(entry.kind);
      const previous = Object.hasOwn(current, id)
        ? current[id as keyof SecretProviders]
        : undefined;
      return [
        id,
        fields !== undefined &&
        previous?.kind === entry.kind &&
        Predicate.isObject(entry.config) &&
        Predicate.isObject(previous.config)
          ? { ...entry, config: rebind(entry.config, previous.config, ...fields) }
          : entry,
      ];
    }),
  ) as SecretProviders;
}
