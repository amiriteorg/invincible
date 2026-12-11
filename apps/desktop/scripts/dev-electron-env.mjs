// The fork's build rebrands the desktop's main process (dist-electron) to read INVAPP_* where upstream reads T3CODE_*
// (fork/rebrand.ts), and dev runs that build. The dev runner and this launcher still speak T3CODE_*, so the launch
// environment carries each T3CODE_* name as INVAPP_* too. An INVAPP_* inherited from the shell is dropped: a shell
// inside the fork's own app could otherwise point dev at its live home.
const UPSTREAM_PREFIX = "T3CODE_";
export const REBRANDED_PREFIX = "INVAPP_";

/** The environment the rebranded dev desktop sees: what upstream's would, under its own names. */
export function withRebrandedEnvNames(env) {
  const launch = {};
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(REBRANDED_PREFIX)) launch[name] = value;
  }
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith(UPSTREAM_PREFIX) && value !== undefined) {
      launch[REBRANDED_PREFIX + name.slice(UPSTREAM_PREFIX.length)] = value;
    }
  }
  return launch;
}
