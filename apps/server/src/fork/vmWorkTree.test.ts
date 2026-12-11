// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  entryNameRefusal,
  readWorkTree,
  type WorkTreeBounds,
  type WorkTreeRead,
} from "./vmWorkTree.ts";

const ROOMY: WorkTreeBounds = { fileBytes: 1 << 20, entries: 1000, totalBytes: 8 << 20 };
const LINUX = HostProcess.Platform.defaultValue() === "linux";
const ON_LINUX = { platform: "linux" } as const;

/** A project's folder, as its VM would leave it, beside a folder outside it that holds what no read may reach. */
function world() {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vm-tree-")));
  const project = NodePath.join(root, "project");
  const outside = NodePath.join(root, "outside");
  NodeFS.mkdirSync(NodePath.join(project, "src"), { recursive: true });
  NodeFS.mkdirSync(outside);
  NodeFS.writeFileSync(NodePath.join(project, "src", "main.ts"), "export {};\n");
  NodeFS.writeFileSync(NodePath.join(outside, "secret.txt"), "SECRET\n");
  return { root, project, outside };
}

const read = (walk: WorkTreeRead) => {
  assert.equal(walk.kind, "read", walk.kind === "refused" ? walk.reason : "");
  return walk.kind === "read" ? walk : { entries: [], skipped: [] };
};

const contents = (walk: WorkTreeRead) =>
  read(walk).entries.map((entry) =>
    entry.kind === "file" ? `${entry.path}: ${entry.content.toString("utf8")}` : entry.path,
  );

/** Each path under `folder` with what it is, its mode, size, times and content: what a read must leave as it was. */
function snapshot(folder: string): Record<string, string> {
  const seen: Record<string, string> = {};
  for (const path of NodeFS.readdirSync(folder, { recursive: true, encoding: "utf8" })) {
    const full = NodePath.join(folder, path);
    const stat = NodeFS.lstatSync(full);
    const content = stat.isFile()
      ? NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(full)).digest("hex")
      : stat.isSymbolicLink()
        ? NodeFS.readlinkSync(full)
        : "";
    seen[path] = [stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs, content].join(" ");
  }
  const top = NodeFS.lstatSync(folder);
  seen["."] = [top.mode, top.mtimeMs, top.ctimeMs].join(" ");
  return seen;
}

describe.runIf(LINUX)("a routed project's working tree, read as data", () => {
  it("a link is read as a link, its target as text: never what it names, file or folder", () => {
    const w = world();
    NodeFS.symlinkSync(
      NodePath.join(w.outside, "secret.txt"),
      NodePath.join(w.project, "file-link"),
    );
    NodeFS.symlinkSync(w.outside, NodePath.join(w.project, "folder-link"));
    const walk = read(readWorkTree(w.project, ROOMY, ON_LINUX));
    assert.deepStrictEqual(
      walk.entries.map((entry) =>
        entry.kind === "link" ? [entry.path, entry.target] : [entry.path, "file"],
      ),
      [
        ["file-link", NodePath.join(w.outside, "secret.txt")],
        ["folder-link", w.outside],
        ["src/main.ts", "file"],
      ],
    );
    assert.notInclude(contents(readWorkTree(w.project, ROOMY, ON_LINUX)).join("\n"), "SECRET");
  });

  it("a FIFO, a socket or a repository's own git is skipped, and a FIFO never waited on", () => {
    const w = world();
    NodeChildProcess.execFileSync("mkfifo", [NodePath.join(w.project, "pipe")]);
    NodeFS.mkdirSync(NodePath.join(w.project, ".git"));
    NodeFS.writeFileSync(NodePath.join(w.project, ".git", "config"), "[core]\n");
    NodeFS.mkdirSync(NodePath.join(w.project, "vendor", ".GIT"), { recursive: true });
    const walk = read(readWorkTree(w.project, ROOMY, ON_LINUX));
    assert.deepStrictEqual(walk.skipped, [
      { path: ".git", why: "a repository's own git" },
      { path: "pipe", why: "a FIFO" },
      { path: "vendor/.GIT", why: "a repository's own git" },
    ]);
    assert.deepStrictEqual(contents(readWorkTree(w.project, ROOMY, ON_LINUX)), [
      "src/main.ts: export {};\n",
    ]);
  });

  it("a file past its bound refuses the walk, as does a walk past its entries or its bytes", () => {
    const w = world();
    NodeFS.writeFileSync(NodePath.join(w.project, "big.bin"), Buffer.alloc(4096, 1));
    const refusal = (bounds: WorkTreeBounds) => {
      const walk = readWorkTree(w.project, bounds, ON_LINUX);
      return walk.kind === "refused" ? walk.reason : "read";
    };
    assert.match(refusal({ ...ROOMY, fileBytes: 4095 }), /big\.bin holds more than 4095 bytes/);
    assert.equal(refusal({ ...ROOMY, fileBytes: 4096 }), "read");
    assert.match(refusal({ ...ROOMY, entries: 2 }), /holds more than 2 entries/);
    assert.match(
      refusal({ ...ROOMY, totalBytes: 4100 }),
      /holds more than 4100 bytes, more than a walk may read/,
    );
  });

  it("a folder the VM swaps for a link once the walk has it open is read as it was, never through the link", () => {
    const w = world();
    // Walked in names' order: "a" first, whose file's turn makes the swap; "b" is open by then, and read after.
    NodeFS.mkdirSync(NodePath.join(w.project, "a"));
    NodeFS.writeFileSync(NodePath.join(w.project, "a", "trigger.txt"), "go\n");
    NodeFS.mkdirSync(NodePath.join(w.project, "b"));
    NodeFS.writeFileSync(NodePath.join(w.project, "b", "kept.txt"), "kept\n");
    let swapped = false;
    const walk = readWorkTree(w.project, ROOMY, {
      ...ON_LINUX,
      leaveOut: (path) => {
        if (path === "a/trigger.txt") {
          NodeFS.renameSync(NodePath.join(w.project, "b"), NodePath.join(w.root, "b-moved"));
          NodeFS.symlinkSync(w.outside, NodePath.join(w.project, "b"));
          swapped = true;
        }
        return false;
      },
    });
    assert.isTrue(swapped);
    assert.deepStrictEqual(contents(walk), [
      "a/trigger.txt: go\n",
      "b/kept.txt: kept\n",
      "src/main.ts: export {};\n",
    ]);
  });

  it("a folder or a file the VM swaps for a link between its listing and its opening is refused, never followed", () => {
    const w = world();
    NodeFS.mkdirSync(NodePath.join(w.project, "b"));
    NodeFS.writeFileSync(NodePath.join(w.project, "b", "kept.txt"), "kept\n");
    NodeFS.writeFileSync(NodePath.join(w.project, "c.txt"), "c\n");
    // Asked about each once it's listed and lstat'd, just before it's opened: the swap's moment.
    const swap = (name: string) => {
      NodeFS.renameSync(NodePath.join(w.project, name), NodePath.join(w.root, `${name}-moved`));
      NodeFS.symlinkSync(
        name === "b" ? w.outside : NodePath.join(w.outside, "secret.txt"),
        NodePath.join(w.project, name),
      );
    };
    const walk = read(
      readWorkTree(w.project, ROOMY, {
        ...ON_LINUX,
        leaveOut: (path) => {
          if (path === "b" || path === "c.txt") swap(path);
          return false;
        },
      }),
    );
    assert.deepStrictEqual(
      walk.skipped.map(({ path, why }) => [path, why.replace(/: \w+$/, "")]),
      [
        ["b", "no longer a folder with no link"],
        ["c.txt", "no longer a file with no link"],
      ],
    );
    assert.deepStrictEqual(
      walk.entries.map((entry) => entry.path),
      ["src/main.ts"],
    );
  });

  it("reads through /proc/self/fd: an opened folder's descriptor lists it, as it does under ProtectProc=invisible", () => {
    const w = world();
    const fd = NodeFS.openSync(w.project, NodeFS.constants.O_RDONLY | NodeFS.constants.O_DIRECTORY);
    try {
      assert.deepStrictEqual(
        NodeFS.readdirSync(`/proc/self/fd/${fd}`).toSorted(),
        NodeFS.readdirSync(w.project).toSorted(),
      );
    } finally {
      NodeFS.closeSync(fd);
    }
  });

  it("nothing is written into the project: every entry's mode, size, times and content are as they were", () => {
    const w = world();
    NodeChildProcess.execFileSync("mkfifo", [NodePath.join(w.project, "pipe")]);
    NodeFS.symlinkSync(w.outside, NodePath.join(w.project, "folder-link"));
    NodeFS.writeFileSync(NodePath.join(w.project, "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
    const before = snapshot(w.project);
    const walk = read(readWorkTree(w.project, ROOMY, ON_LINUX));
    assert.deepStrictEqual(snapshot(w.project), before);
    assert.deepStrictEqual(
      walk.entries.flatMap((entry) =>
        entry.kind === "file" ? [[entry.path, entry.executable]] : [],
      ),
      [
        ["run.sh", true],
        ["src/main.ts", false],
      ],
    );
  });
});

describe("a folder's listing", () => {
  it("names no entry that holds a /, is . or .., or is empty: each is refused before anything is opened", () => {
    for (const name of ["a/b", "/", ".", "..", "", "nul\0"]) {
      assert.match(entryNameRefusal(name) ?? "", /is no name of one entry in a folder/, name);
    }
    for (const name of ["main.ts", "..hidden", ".env", "a b", "line\nbreak"]) {
      assert.isNull(entryNameRefusal(name), name);
    }
  });
});

describe("off Linux", () => {
  it("a routed project's working tree is never read: there's no /proc/self/fd to read it through", () => {
    const w = world();
    const walk = readWorkTree(w.project, ROOMY, { platform: "darwin" });
    assert.deepStrictEqual(walk, {
      kind: "refused",
      reason: "a routed project's working tree is read on Linux alone, through /proc/self/fd",
    });
  });
});
