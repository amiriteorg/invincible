// Run: node --test fork/mobile/release.test.ts
// The phone apps' release (fork/mobile/release.sh, fork/mobile/mini-build.sh): what is checked before an upload, and what is
// refused before anything is sent to the Mac mini. The mini is stood in for by a fake `ssh` that logs and refuses all.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { compare } from "./entitlements.mjs";

const HERE = import.meta.dirname;
const temp = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv2-phone-"));

// As an archive of the app is signed (Apple Development), and as the App Store's export signs it.
const ARCHIVED = {
  "application-identifier": "TEAMID1234.sh.invincible.bot",
  "aps-environment": "development",
  "com.apple.developer.team-identifier": "TEAMID1234",
  "com.apple.security.application-groups": ["group.sh.invincible.bot"],
  "get-task-allow": true,
  "keychain-access-groups": ["TEAMID1234.sh.invincible.bot"],
};
const EXPORTED = {
  ...ARCHIVED,
  "aps-environment": "production",
  "beta-reports-active": true,
  "get-task-allow": false,
};

NodeTest.test("an export with what the archive asks for, for the App Store, passes", () => {
  NodeAssert.deepEqual(compare(ARCHIVED, EXPORTED), []);
  const extension = { ...ARCHIVED, "aps-environment": undefined };
  delete extension["aps-environment"];
  delete extension["keychain-access-groups"];
  const exported = { ...extension, "beta-reports-active": true, "get-task-allow": false };
  NodeAssert.deepEqual(compare(extension, exported), []);
});

for (const [why, exported] of [
  // What an archive built unsigned exports as: it uploads, and the app loses its group, its keychain and push.
  [
    "an export of an unsigned archive",
    {
      "application-identifier": "TEAMID1234.sh.invincible.bot",
      "beta-reports-active": true,
      "com.apple.developer.team-identifier": "TEAMID1234",
      "get-task-allow": false,
    },
  ],
  ["push still for development", { ...EXPORTED, "aps-environment": "development" }],
  ["a debugger allowed", { ...EXPORTED, "get-task-allow": true }],
  ["another app group", { ...EXPORTED, "com.apple.security.application-groups": ["group.other"] }],
  [
    "an entitlement the archive hasn't",
    { ...EXPORTED, "com.apple.developer.icloud-services": ["CloudKit"] },
  ],
] as const)
  NodeTest.test(`an export with ${why} is refused, naming entitlements, never their values`, () => {
    const problems = compare(ARCHIVED, exported);
    NodeAssert.ok(problems.length > 0);
    for (const problem of problems) NodeAssert.doesNotMatch(problem, /TEAMID1234|group\.|CloudKit/);
  });

/** release.sh in a repository of its own, with `ssh` and `git ls-remote`'s main stood in for. */
function release(
  args: ReadonlyArray<string>,
  { dirty = false, behind = false, mini = "galahad@mini.invalid", builds = false } = {},
) {
  const repo = temp();
  const git = (...more: string[]) =>
    NodeChildProcess.execFileSync("git", ["-C", repo, ...more], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.invalid",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.invalid",
      },
    }).trim();
  for (const file of ["release.sh", "mini-build.sh", "entitlements.mjs"]) {
    NodeFS.mkdirSync(NodePath.join(repo, "fork", "mobile"), { recursive: true });
    NodeFS.copyFileSync(NodePath.join(HERE, file), NodePath.join(repo, "fork", "mobile", file));
  }
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "x");
  // main on "GitHub": this commit, or one past it.
  const remote = temp();
  git("clone", "-q", "--bare", repo, remote);
  if (behind) {
    NodeFS.writeFileSync(NodePath.join(repo, "later"), "x");
    git("add", ".");
    git("commit", "-q", "-m", "later");
    git("push", "-q", remote, "HEAD:main");
    git("reset", "-q", "--hard", "HEAD~1");
  }
  if (dirty) NodeFS.writeFileSync(NodePath.join(repo, "stray"), "a file not committed\n");
  const bin = temp();
  const log = NodePath.join(bin, "ssh.log");
  NodeFS.writeFileSync(
    NodePath.join(bin, "ssh"),
    // `builds`: the mini takes the copy (mkdir, tar) and its build fails; otherwise it refuses everything.
    builds
      ? `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${log}"\ncat > /dev/null\ncase "$*" in *mini-build.sh*) exit 1 ;; esac\nexit 0\n`
      : `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${log}"\nexit 97\n`,
    { mode: 0o755 },
  );
  const run = NodeChildProcess.spawnSync(
    "bash",
    [NodePath.join(repo, "fork/mobile/release.sh"), ...args],
    {
      encoding: "utf8",
      input: "",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: temp(),
        INVAPP_MINI: mini,
        INVAPP_MAIN_REMOTE: remote,
        INVAPP_PHONE_OUT: temp(),
      },
    },
  );
  const calls = NodeFS.existsSync(log) ? NodeFS.readFileSync(log, "utf8").trim().split("\n") : [];
  return { run, calls };
}

for (const [why, args, options, said] of [
  ["no platform is named", [], {}, /usage/],
  ["the platform isn't one", ["windows"], {}, /usage/],
  ["no mini is named", ["android"], { mini: "" }, /the Mac mini/],
  ["the tree isn't clean", ["android"], { dirty: true }, /isn't clean/],
  ["the commit isn't main's head", ["ios"], { behind: true }, /main's head/],
] as const)
  NodeTest.test(`nothing is sent to the mini where ${why}`, () => {
    const { run, calls } = release(args, options);
    NodeAssert.notEqual(run.status, 0);
    NodeAssert.match(run.stderr, said);
    NodeAssert.deepEqual(calls, []);
  });

NodeTest.test("main's head, from a clean tree, goes to the mini", () => {
  const { run, calls } = release(["android"]);
  // The stand-in refuses the copy, so the run stops there.
  NodeAssert.notEqual(run.status, 0);
  NodeAssert.equal(calls.length, 1, calls.join("\n"));
  NodeAssert.match(calls[0]!, /mkdir work\/invapp-desk\.noindex\/phone-[0-9a-f]{12}-[0-9]{12}$/);
});

/** mini-build.sh as the mini runs it, in a home of its own. */
function miniBuild(
  args: ReadonlyArray<string>,
  { checkout = false, stdin = "", keychain = false, locked = false as boolean | "dead" } = {},
) {
  const home = temp();
  const copy = NodePath.join(
    home,
    "work",
    "invapp-desk.noindex",
    "phone-0123456789ab-202612041200",
  );
  NodeFS.mkdirSync(copy, { recursive: true });
  if (checkout) NodeFS.mkdirSync(NodePath.join(copy, ".git"));
  if (keychain) {
    NodeFS.mkdirSync(NodePath.join(home, "Library", "Keychains"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(home, "Library", "Keychains", "invincible-ios.keychain-db"),
      "",
    );
    NodeFS.mkdirSync(NodePath.join(home, ".invincible-ios"));
    NodeFS.writeFileSync(NodePath.join(home, ".invincible-ios", "keychain-pass"), "not-a-password");
  }
  const lock = NodePath.join(home, "work", "invapp-desk.noindex", "tmp", "ios-signing.lock");
  if (locked !== false) {
    NodeFS.mkdirSync(lock, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(lock, "pid"),
      `${locked === "dead" ? 999_999 : process.pid}\n`,
    );
    NodeFS.mkdirSync(NodePath.join(home, "work", "invapp-desk.noindex", "tmp", "asc.left"));
  }
  const run = NodeChildProcess.spawnSync("bash", [NodePath.join(HERE, "mini-build.sh"), ...args], {
    encoding: "utf8",
    input: stdin,
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home },
  });
  return Object.assign(run, { lock });
}

const COPY = "phone-0123456789ab-202612041200";
for (const [why, args, options, said] of [
  ["the copy's name isn't one", ["../elsewhere", "202612041200", "ios"], {}, /not a copy's name/],
  ["the build isn't a minute", [COPY, "2026", "android"], {}, /yyyymmddHHMM/],
  ["the platform isn't one", [COPY, "202612041200", "web"], {}, /ios-prepare, ios or android/],
  ["there's no iOS keychain", [COPY, "202612041200", "ios"], {}, /no iOS keychain/],
  [
    "it is a git checkout",
    [COPY, "202612041200", "android"],
    { checkout: true },
    /not a git checkout/,
  ],
] as const)
  NodeTest.test(`the mini builds nothing where ${why}`, () => {
    const run = miniBuild(args, options);
    NodeAssert.notEqual(run.status, 0);
    NodeAssert.match(run.stderr, said);
  });

// What the signing step is sent: the ids, then a key (made up here).
const SIGNING_INPUT =
  "ASC_KEY_ID=ABCDE12345\nASC_ISSUER_ID=01234567-89ab-cdef-0123-456789abcdef\n" +
  "-----BEGIN PRIVATE KEY-----\nnot-a-key\n-----END PRIVATE KEY-----\n";

NodeTest.test("a second signing step is refused while one holds the keychain", () => {
  const run = miniBuild([COPY, "202612041200", "ios"], {
    keychain: true,
    locked: true,
    stdin: SIGNING_INPUT,
  });
  NodeAssert.notEqual(run.status, 0);
  NodeAssert.match(run.stderr, /another iPhone build is signing/);
  // The lock is the other build's: this one leaves it.
  NodeAssert.ok(NodeFS.existsSync(run.lock));
});

NodeTest.test(
  "the signing step needs the project made first, and frees the lock however it ends",
  () => {
    const run = miniBuild([COPY, "202612041200", "ios"], { keychain: true, stdin: SIGNING_INPUT });
    NodeAssert.notEqual(run.status, 0);
    NodeAssert.match(run.stderr, /run ios-prepare first/);
    NodeAssert.ok(!NodeFS.existsSync(run.lock));
  },
);

NodeTest.test("a lock whose step was killed is taken over, and that step's key folders go", () => {
  const run = miniBuild([COPY, "202612041200", "ios"], {
    keychain: true,
    locked: "dead",
    stdin: SIGNING_INPUT,
  });
  NodeAssert.match(run.stderr, /run ios-prepare first/);
  NodeAssert.ok(!NodeFS.existsSync(run.lock));
  NodeAssert.ok(!NodeFS.existsSync(NodePath.join(NodePath.dirname(run.lock), "asc.left")));
});

NodeTest.test("a release whose build fails removes the copy it made on the mini", () => {
  const { run, calls } = release(["android"], { builds: true });
  NodeAssert.notEqual(run.status, 0);
  NodeAssert.match(calls.at(-2)!, /mini-build\.sh phone-[0-9a-f]{12}-[0-9]{12} [0-9]{12} android$/);
  NodeAssert.match(
    calls.at(-1)!,
    /rm -rf work\/invapp-desk\.noindex\/phone-[0-9a-f]{12}-[0-9]{12} /,
  );
});
