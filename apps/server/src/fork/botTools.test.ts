import { assert, it } from "@effect/vitest";

import { onlyMcpServers } from "./botTools.ts";

it("a bot's task turns off every configured server its record doesn't name", () => {
  const servers = {
    github: { enabled: true },
    search: { enabled: true },
    mail: { enabled: false },
  } as never;
  assert.deepStrictEqual(onlyMcpServers({ mcpServers: servers }, ["github", "mail"]), {
    mcpServers: { search: false },
  });
  assert.deepStrictEqual(onlyMcpServers({ mcpServers: servers }, []), {
    mcpServers: { github: false, search: false, mail: false },
  });
});
