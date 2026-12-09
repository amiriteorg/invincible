// Feature probes for the host tools switch.sh, rollback.sh, and zone.sh need: ln (-sfnT, -f), mv (-T), timeout (exit 124),
// and Bash 5+ (EPOCHREALTIME). Works on both GNU coreutils and Ubuntu's uutils coreutils without inspecting --version text.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export interface SwitchTools {
  readonly ln: string | null;
  readonly mv: string | null;
  readonly timeout: string | null;
  readonly bash: string | null;
}

const DEFAULT_EXTRA_BASH = ["/opt/homebrew/bin/bash", "/usr/local/bin/bash", "/bin/bash"] as const;

function isExecutableFile(file: string): boolean {
  try {
    NodeFS.accessSync(file, NodeFS.constants.X_OK);
    return NodeFS.statSync(file).isFile();
  } catch {
    return false;
  }
}

function candidates(names: readonly string[], pathEnv: string): string[] {
  // Absolute folders only: "." or any relative entry names whatever folder the probe runs in, so a file of that name
  // there would be taken for the host's tool.
  const dirs = pathEnv.split(NodePath.delimiter).filter((dir) => NodePath.isAbsolute(dir));
  const found: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    for (const dir of dirs) {
      const full = NodePath.join(dir, name);
      if (seen.has(full)) continue;
      seen.add(full);
      if (isExecutableFile(full)) found.push(full);
    }
  }
  return found;
}

function hasEntry(file: string): boolean {
  try {
    NodeFS.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

/** Whether `bin` supports `ln -sfnT` (true `-T` semantics) and `ln -f` over an existing file. */
export function supportsLn(bin: string): boolean {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-probe-ln-"));
  try {
    NodeFS.mkdirSync(NodePath.join(dir, "a"));
    NodeFS.mkdirSync(NodePath.join(dir, "b"));
    const link = NodePath.join(dir, "link");
    NodeFS.symlinkSync("a", link);
    const sym = NodeChildProcess.spawnSync(bin, ["-sfnT", "b", link], {
      stdio: "ignore",
      timeout: 5000,
    });
    if (
      sym.status !== 0 ||
      NodeFS.readlinkSync(link) !== "b" ||
      hasEntry(NodePath.join(dir, "a", "b"))
    ) {
      return false;
    }
    // Proves -T (no-target-directory) is actually enforced rather than stripped while -n alone handles a symlink.
    const realdir = NodePath.join(dir, "realdir");
    NodeFS.mkdirSync(realdir);
    NodeFS.writeFileSync(NodePath.join(realdir, "keep"), "1");
    const refuse = NodeChildProcess.spawnSync(bin, ["-sfnT", "b", realdir], {
      stdio: "ignore",
      timeout: 5000,
    });
    if (
      refuse.error !== undefined ||
      refuse.status === null ||
      refuse.status === 0 ||
      hasEntry(NodePath.join(realdir, "b")) ||
      !hasEntry(NodePath.join(realdir, "keep"))
    ) {
      return false;
    }
    const src = NodePath.join(dir, "src");
    const dst = NodePath.join(dir, "dst");
    NodeFS.writeFileSync(src, "1");
    NodeFS.writeFileSync(dst, "2");
    const hard = NodeChildProcess.spawnSync(bin, ["-f", src, dst], {
      stdio: "ignore",
      timeout: 5000,
    });
    return hard.status === 0 && NodeFS.statSync(src).ino === NodeFS.statSync(dst).ino;
  } catch {
    return false;
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether `bin` supports `mv -T` (atomically replacing a symlink to a dir, refusing a dir target, renaming a dir) and `mv -f`. */
export function supportsMv(bin: string): boolean {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-probe-mv-"));
  try {
    NodeFS.mkdirSync(NodePath.join(dir, "a"));
    NodeFS.mkdirSync(NodePath.join(dir, "b"));
    const cur = NodePath.join(dir, "cur");
    const next = NodePath.join(dir, "next");
    NodeFS.symlinkSync("a", cur);
    NodeFS.symlinkSync("b", next);
    const sym = NodeChildProcess.spawnSync(bin, ["-T", next, cur], {
      stdio: "ignore",
      timeout: 5000,
    });
    if (
      sym.status !== 0 ||
      NodeFS.readlinkSync(cur) !== "b" ||
      hasEntry(next) ||
      hasEntry(NodePath.join(dir, "a", "next"))
    ) {
      return false;
    }
    const realdir = NodePath.join(dir, "realdir");
    const file = NodePath.join(dir, "file");
    NodeFS.mkdirSync(realdir);
    NodeFS.writeFileSync(NodePath.join(realdir, "keep"), "1");
    NodeFS.writeFileSync(file, "1");
    const refuse = NodeChildProcess.spawnSync(bin, ["-T", file, realdir], {
      stdio: "ignore",
      timeout: 5000,
    });
    if (
      refuse.error !== undefined ||
      refuse.status === null ||
      refuse.status === 0 ||
      !hasEntry(file) ||
      hasEntry(NodePath.join(realdir, "file"))
    ) {
      return false;
    }
    const stage = NodePath.join(dir, "stage");
    const dest = NodePath.join(dir, "dest");
    NodeFS.mkdirSync(stage);
    NodeFS.writeFileSync(NodePath.join(stage, "ok"), "1");
    const moved = NodeChildProcess.spawnSync(bin, ["-T", stage, dest], {
      stdio: "ignore",
      timeout: 5000,
    });
    if (
      moved.status !== 0 ||
      hasEntry(stage) ||
      NodeFS.readFileSync(NodePath.join(dest, "ok"), "utf8") !== "1"
    ) {
      return false;
    }
    const src = NodePath.join(dir, "src");
    const dst = NodePath.join(dir, "dst");
    NodeFS.writeFileSync(src, "new");
    NodeFS.writeFileSync(dst, "old");
    const forced = NodeChildProcess.spawnSync(bin, ["-f", src, dst], {
      stdio: "ignore",
      timeout: 5000,
    });
    return forced.status === 0 && !hasEntry(src) && NodeFS.readFileSync(dst, "utf8") === "new";
  } catch {
    return false;
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether `bin` runs a command cleanly (exit 0) and terminates an expired one with exit code 124. */
export function supportsTimeout(bin: string): boolean {
  const fast = NodeChildProcess.spawnSync(bin, ["5", process.execPath, "-e", ""], {
    stdio: "ignore",
    timeout: 5000,
  });
  if (fast.status !== 0) return false;
  const expired = NodeChildProcess.spawnSync(
    bin,
    ["0.1", process.execPath, "-e", "setTimeout(() => {}, 5000)"],
    { stdio: "ignore", timeout: 2000 },
  );
  return expired.status === 124;
}

/** Whether `bin` is Bash 5+ with EPOCHREALTIME. */
export function supportsBash(bin: string): boolean {
  const ran = NodeChildProcess.spawnSync(
    bin,
    ["-c", 'printf "%s %s\\n" "${BASH_VERSINFO[0]}" "${EPOCHREALTIME}"'],
    { encoding: "utf8", timeout: 5000 },
  );
  if (ran.status !== 0) return false;
  const [major, realtime] = ran.stdout.trim().split(" ");
  return Number(major) >= 5 && /^\d+[.,]\d+$/u.test(realtime ?? "");
}

/** Finds working ln, mv, timeout and Bash 5+ binaries on `path` by probing each feature in a temp dir. */
export function findSwitchTools({
  path = process.env.PATH ?? "",
  extraBash = DEFAULT_EXTRA_BASH,
}: {
  readonly path?: string;
  readonly extraBash?: readonly string[];
} = {}): SwitchTools {
  const ln = candidates(["ln", "gln"], path).find(supportsLn) ?? null;
  const mv = candidates(["mv", "gmv"], path).find(supportsMv) ?? null;
  const timeout = candidates(["timeout", "gtimeout"], path).find(supportsTimeout) ?? null;
  const bashCandidates = [...candidates(["bash"], path), ...extraBash.filter(isExecutableFile)];
  const bash = [...new Set(bashCandidates)].find(supportsBash) ?? null;
  return { ln, mv, timeout, bash };
}

function missingSwitchTools(tools: SwitchTools): string[] {
  const missing: string[] = [];
  if (tools.ln === null) missing.push("ln (-sfnT, -f)");
  if (tools.mv === null) missing.push("mv (-T)");
  if (tools.timeout === null) missing.push("timeout (exit 124)");
  if (tools.bash === null) missing.push("bash (>= 5, EPOCHREALTIME)");
  return missing;
}

export function switchToolsSkip(tools: SwitchTools): { readonly skip?: string } {
  const missing = missingSwitchTools(tools);
  return missing.length === 0
    ? {}
    : {
        skip: `missing ${missing.join(", ")} here (on a Mac: brew install coreutils bash)`,
      };
}
