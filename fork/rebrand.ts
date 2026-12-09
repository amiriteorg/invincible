// The fork's wording, applied when a bundle is built, so that upstream's source merges as it is (FORK.md): what a person
// sees, what could collide with a T3 Code on the same machine (variables, scheme, service and storage names), and every host
// T3 runs, sent to `.invalid`, which never resolves. Where data lives is edited in the source too.

// @effect-diagnostics-next-line nodeBuiltinImport:off -- build configs load this before any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { CLI, DESKTOP_ID, DISPLAY_NAME, ENV_PREFIX, NOWHERE, PRODUCT, SCHEME } from "./ids.ts";

/** Upstream's name for its product, in every spelling its sources use. */
const PRODUCT_NAME = /\bT3(?:\s+|%20|[-_]?)Code\b(?![A-Za-z_(])/g;

/**
 * The web app's page and the name it titles itself with, where upstream's name is the app's as it is shown (fork/ids.ts):
 * the page's title and splash, and the name of its tabs and windows. Elsewhere it is PRODUCT, a word in a sentence or a name
 * something is kept under.
 */
const DISPLAYED = /[\\/]apps[\\/]web[\\/](?:index\.html|src[\\/]branding\.ts)$/;

const COMMANDS =
  "app|auth|browser|command|connect|doctor|environment|feedback|install|launcher|pair|policy|project|release|service|serve|start|status|theme|thread|trace|triage|uninstall|up|update|workflow";

/**
 * Upstream's repository as a live address. Also rewritten in a package.json of our own, which code can import whole (the
 * server reads its version from it), where every other word stays.
 */
const ADDRESSES: ReadonlyArray<readonly [RegExp, string]> = [
  [/raw\.githubusercontent\.com\/pingdotgg\/t3code/g, NOWHERE],
  [/(?<!api\.)github\.com\/pingdotgg\/t3code/g, NOWHERE],
  [/api\.github\.com\/repos\/pingdotgg\/t3code/g, NOWHERE],
  // The bare name, which code puts behind `https://github.com/`: an account's name has no dot, so nobody can ever own this
  // one. (`invincible` is somebody's.)
  [/pingdotgg\/t3code/g, `${NOWHERE}/app`],
  // Upstream's audio.cpp, whose releases hold the library, eSpeak's data and the voice clips its read aloud downloads: the
  // fork has no voice (FORK.md). The name alone is a model file's id there, kept as the folder it is cached under.
  [/github\.com\/pingdotgg\/audio\.cpp/g, NOWHERE],
  [/pingdotgg\/audio\.cpp/g, `${NOWHERE}/audio.cpp`],
];

/** In order: hosts and ids first (they contain the shorter names), then names, then what is left of "T3". */
export const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  // Hosts. `t3.chat`/`t3.codes`/`t3.tools` in any form, and upstream's repository as a live address.
  [/\b(?:[a-z0-9-]+\.)*t3\.(?:codes|chat|tools)\b/g, NOWHERE],
  [/\bt3tools\.com\b/g, NOWHERE],
  ...ADDRESSES,
  [/phc_[A-Za-z0-9]{20,}/g, "off"],
  // Upstream's server package on npm, where its updates are looked up and installed from: there is none of this one.
  [/registry\.npmjs\.org\/t3\//g, `${NOWHERE}/`],
  // Home on an SSH host the desktop launches a server on.
  [/\$HOME\/\.t3(?=[/"])/g, "$$HOME/.invincible-app"],
  [/readlink \.t3\)/g, "readlink .invincible-app)"],

  // Ids.
  [/com\.t3tools\.[tT]3[cC]ode\b/g, DESKTOP_ID],
  [/com\.t3tools\.SnapShot\b/g, `${DESKTOP_ID}.SnapShot`],
  [/\bT3Tools\.Policies\.T3Code\b/g, "Invincible.Policies.App"],
  [/\bT3Tools\\\\T3Code\b/g, "Invincible\\\\App"],
  [/refs\/t3\//g, "refs/invapp/"],
  [/(?<=["`])\.t3\/sparse-checkout/g, ".invincible-app/sparse-checkout"],

  // Environment variables, and everything else spelled `t3code` (scheme, storage keys, service and cache names), also
  // where a terminal colour code runs into it (`\x1b[1;36mt3code`, the appearance settings' preview prompt).
  [/\bT3CODE_/g, ENV_PREFIX],
  [
    /(?:(?<![A-Za-z0-9@])|(?<=\\x1[bB]\[[\d;]*m))t3code(?![A-Za-z0-9])(?!\.preparedServerCache)/g,
    SCHEME,
  ],

  // The agents' tool server and its tools.
  [/(?<![A-Za-z0-9])t3_code(?!_[a-z]*_instructions)/g, "invincible"],
  [/(?<![A-Za-z0-9])t3-code(?![a-z])/g, "invincible"],
  // Named one by one: `t3_write_pty` is an import of the compiled terminal, and must stay.
  [
    /(?<![A-Za-z0-9])t3_(?=(?:attachment|background|code|environment|feedback|pending|preview|project|queue|submit|theme|thread|workflow|worktree)(?:_|\b))/g,
    "inv_",
  ],
  [/(?<![A-Za-z0-9.])t3\.json\b/g, "invincible.json"],

  [/\.codex-t3\b/g, ".codex-2"],

  // The command. `npx` first: it would fetch whatever npm's `invapp` is, and nobody has published one of ours.
  [/npx t3(?:@(?:latest|\$\{[^}]*\}))?(?=[ "'`.\\])/g, CLI],
  [new RegExp(`(?<![\\w./@$-])t3(?= (?:${COMMANDS})\\b)`, "g"), CLI],
  [/`t3`/g, `\`${CLI}\``],
  [/Command\.make\("t3"/g, `Command.make("${CLI}"`],
  [/commandPath: \["t3"/g, `commandPath: ["${CLI}"`],
  [/`t3 \$\{((?:input\.)?subcommand)\}`/g, `\`${CLI} \${$1}\``],
  [/resolveCommandPath\("t3"\)/g, `resolveCommandPath("${CLI}")`],

  // Pairing: a code, in the same word everywhere, and what to do about one that isn't taken.
  [
    /(["`])Pair another environment to this client\.\1/g,
    `$1Run ${CLI} pair on the server, then paste the link it prints, or type its address and code.$1`,
  ],
  [
    /(["`])Invalid pairing token\. Check the token and try again\.\1/g,
    `$1That pairing code is wrong, already used or expired. Make a new one with ${CLI} pair on the server.$1`,
  ],
  [
    /(["`])Enter a pairing token to (continue|start a session with this environment)\.\1/g,
    "$1Enter a pairing code to $2.$1",
  ],
  [
    /This one-time pairing token was already submitted\./g,
    "This one-time pairing code was already submitted.",
  ],
  [/<T>Pairing token<\/T>/g, "<T>Pairing code</T>"],
  [
    /accepts one-time pairing tokens\. Pairing links can open this page directly, or you can paste the token here\./g,
    "accepts one-time pairing codes. Pairing links can open this page directly, or you can paste the code here.",
  ],
  [/one-time pairing tokens are both accepted/g, "one-time pairing codes are both accepted"],
  [/(["`])(?:Could not add backend|Failed to add backend\.)\1/g, "$1Couldn't connect$1"],
  [/(["`])Backend added\1/g, "$1Connected$1"],
  [/(["`])Add the backend at ([^"`?]+)\?\1/g, "$1Connect to $2?$1"],
  [/\bAdd this backend\?/g, "Connect to this server?"],
  [/\bThis link adds a backend to this browser\./g, "This link connects this browser to a server."],
  [/(?<=[>"`])Add backend(?=[<"`])/g, "Connect"],
  [/\bbackend\.example\.com\b/g, "server.example.com"],
  [/\bgt`Add Environment`/g, "gt`Add server`"],
  [/(["`])Enter a backend (?:host|URL)\.\1/g, "$1Enter the server's address.$1"],
  [/(["`])Backend URL is invalid\.\1/g, "$1That address isn't one.$1"],
  // "Update this environment's T3 Code server": the server is the environment, so it is named once.
  [
    /\b([Tt]h(?:is|e)) environment's (\$\{\{ product: "T3 Code" \}\}|T3 Code) server\b/g,
    "$1 $2 server",
  ],

  // An agent's environment variables, where upstream's heading says only the half that is the machine elsewhere.
  [
    /title=\{gt`Environment`\}(\s+inert=\{readOnly \|\| instanceLocks)/g,
    "title={gt`Environment variables`}$1",
  ],

  // Who knows a server as an environment finds it by that.
  [/msg\("(?=link peer another machine|add pair backend host)/g, 'msg("linked environments '],

  // What the fork leaves out, and what a sign-in needs.
  [/run `(?:t3|invapp) up`, or re-run with --tailscale\./g, "re-run with --tailscale."],
  [/re-run with --tailscale or use T3 Connect\./g, "re-run with --tailscale."],
  [
    /See your agents, import projects, and set up your phone\./g,
    "See your agents and import projects.",
  ],
  [
    /Claude could not authenticate\. For subscription login, run \\`claude auth login\\` on this environment's machine\$\{configuration\}, then start a new thread\. For API-key authentication, check this instance's configured credentials\./g,
    "Claude's sign-in was refused. Sign in again (claude auth login${configuration}) and send your message again, or start a new thread if that fails. With an API key, check this agent's settings.",
  ],
  [
    /Claude Code is not authenticated\. Run `claude auth login` and try again\./g,
    "Claude isn't signed in. Sign in with claude auth login.",
  ],
  [
    /Codex CLI is not authenticated\. Run `codex login` and try again\./g,
    "Codex isn't signed in. Sign in with codex login.",
  ],
  [
    /Claude Agent CLI \(`claude`\) was not found on PATH\./g,
    "Claude Code isn't installed, or not on the PATH.",
  ],
  [
    /Could not start Codex CLI \(\\`(\$\{codexSettings\.binaryPath\})\\`\)\./g,
    "Could not start Codex ($1).",
  ],
  [/\bRetrying provider \(/g, "Trying again ("],
  [/\bProvider recovered \(([^()"]+) retries\)/g, "Went on after $1 tries"],
  [/\bProvider error after (\$\{\{[^}]*\}\}|\S+) retries/g, "Stopped after $1 tries"],
  [/\bProvider retry stopped \(/g, "Stopped trying ("],
  [/(["`])Provider error\1/g, "$1Something went wrong$1"],

  // The brand where upstream draws it, its mark and then "Code": the I-beam (STAND_INS) and the name as it is shown, which
  // the home link it makes is called by. The mark says nothing beside the name. GT's compiler turns the link's label into a
  // lookup by the hash of upstream's English ("T3 Code home") before the wording runs: its words are each language's
  // catalog's, and English's the text GT compiles into the call, both after that hash.
  [
    /(-- product wordmark \*\/\}\s*(?:\{"|<span\b[^>]*>))Code(?="\}|<\/span>)/g,
    `$1${DISPLAY_NAME}`,
  ],
  [/(?<=role="img" aria-label=")T3 Code(?=">\s*<T3Wordmark\b)/g, DISPLAY_NAME],
  [/<T3Wordmark aria-label="T3"/g, "<T3Wordmark aria-hidden"],
  [
    new RegExp(
      `(?<=18600b36873c0a35["'\`](?::|,\\s*\\$_tree:)\\s*["'\`][^"'\`]*)${PRODUCT_NAME.source}`,
      "g",
    ),
    DISPLAY_NAME,
  ],

  // The product.
  [PRODUCT_NAME, PRODUCT],
  [/<strong>T3<\/strong> Code/g, `<strong>${PRODUCT}</strong>`],
  [/\bT3\s+Connect\b/g, "cloud connect"],
  [/\bT3\s+Chat\b/g, "Rose"],
  [/\bT3 Tools, Inc\.?/g, PRODUCT],
  // Not the global a workflow file reads (`T3: { … }` where the server sets it, `} = T3;` where a file takes it): the
  // name of an API, which the fork's workflows and the workflow skill spell T3.
  [
    /(?:\b|(?<=\\n))(?<!\}\s*=\s*)T3(?!:\s*\{)(?=(?:'s|’s|\s+[A-Za-z]|[.,:;)](?:\s|["'`])|-launched\b))/g,
    PRODUCT,
  ],
  // Upstream's "a T3 Code server" is said "an" before a product whose name begins with a vowel.
  [new RegExp(`\\b([Aa]) (?=${/^[AEIOU]/.test(PRODUCT) ? PRODUCT : "(?!)"}\\b)`, "g"), "$1n "],
  // The title a tab or window gets for a server on another stage: from the name shown, not the desktop app's baseName,
  // which Electron and its Keychain item are named by.
  [
    /(?<=resolveServerBackedAppDisplayName\(\{\s*baseName: )APP_BASE_NAME\b/g,
    JSON.stringify(DISPLAY_NAME),
  ],
];

/** What a person reads: the text of a `gt`/`msg` call, of a `<T>`, or of a command's help. What a search also finds stays. */
const PROSE =
  /(?<!searchTerms:\s*\[\s*)\b(?:gt|msg|withDescription|withShortDescription|Error)\(\s*"(?:[^"\\]|\\.)*"|(?<![\w$)])<T(?:\s+[\w-]+=(?:"[^"]*"|\{[^{}]*\}))*\s*>[\s\S]*?<\/T>/g;

/** What isn't text in a `<T>`: its tags, and what the code puts in. */
const NOT_TEXT = /(<[^>]*>|\{(?:[^{}]|\{[^{}]*\})*\})/;

/**
 * Upstream calls a machine an agent runs on an environment; here it is a server, as everybody calls it. Only where it is
 * read: never a placeholder (`{environment}`), a property, the command `environment`, or the variables of a process.
 */
const SERVERS: ReadonlyArray<readonly [RegExp, string | ((...found: string[]) => string)]> = [
  [/\b([Tt])his environment's machine\b/g, "$1his server"],
  [/\b(the|each|an?) environment's (?:own )?(?:machine|server)\b/g, "$1 server"],
  [/\benvironment's (?:own )?(?:machine|server)\b/g, "server"],
  [/\b([Ss])erver environment\b/g, "$1erver"],
  [/\benvironment servers\b/g, "servers"],
  [/\b([Aa])n(\s+)(?:execution )?environment\b(?! variable)/g, "$1$2server"],
  [/\bexecution environments\b/g, "servers"],
  [
    /(?:(?<=\\n)|(?<![{.\w/-]|\b(?:t3|invapp) |provider's ))([Ee])nvironment(s?)\b(?!\/| variable)/g,
    "\u0000$1$2",
  ],
  [
    /(?<![{.\w/-]|\b(?:WSL|Windows) )([Bb])ackend(s?)\b(?! child|\/)/g,
    (_whole, first, plural) => `${first === "B" ? "S" : "s"}erver${plural}`,
  ],
  [/\u0000E(s?)/g, "Server$1"],
  [/\u0000e(s?)/g, "server$1"],
];

function servers(prose: string): string {
  let out = prose;
  for (const [pattern, replacement] of SERVERS) out = out.replace(pattern, replacement as string);
  return out;
}

/** Upstream's other word for an agent, where it is one: not a Git host, a place of secrets, or who hears a voice. */
const AGENTS: ReadonlyArray<readonly [RegExp, string | ((...found: string[]) => string)]> = [
  [/(?<![{.\w/-])([Pp]rovider) instance(s?)\b/g, "$1$2"],
  [/(?:(?<=\\n)|(?<![{.\w/-]))([Aa])(\s+)provider\b/g, "$1n$2agent"],
  [
    /(?:(?<=\\n)|(?<![{.\w/-]))([Pp])rovider(s?)\b(?!\/|-[a-z]+-)/g,
    (_whole, first, plural) => `${first === "P" ? "A" : "a"}gent${plural}`,
  ],
];
const NO_AGENT =
  /[Ss]ource control|1Password|[Ss]ecret|endpoint provider|\bACP\b|text generation provider|configure this provider|provider variable|Filter by provider|filter provider|detects your language|Provider updated\.|Provider-managed|Usage providers|Return to the provider/;
const NO_AGENTS_FILE =
  /(?:secret|sourceControl|gitActions|pullRequest|voice|speech|transcription|readAloud|acp|textGenerator|linkEnvironment|clone)[^/]*$|(?:pull-?request|source-?control)s?\/|\/operations\/projects\.|\/(?:server|infra|desktop)\//i;
/** What stands around a string says whose name it is: a page's, or the context a translator is given. */
const OTHERS_NAME =
  /SourceControl\w*: $|^"?\)?,\s*\{\s*\$context:\s*"[^"]*(?:source control|Git host)|\bcontext:\s*"[^"]*(?:source control|Git host)[^"]*",?\s*\}\)\s*$/;

function agents(prose: string): string {
  if (NO_AGENT.test(prose)) return prose;
  let out = prose;
  for (const [pattern, replacement] of AGENTS) out = out.replace(pattern, replacement as string);
  return out;
}

/** Which of our files it is, wherever the checkout lies. */
const ours = (id: string): string =>
  /^.*(\/(?:apps|packages)\/.*)$/.exec(id.split("?")[0]!.replaceAll("\\", "/"))?.[1] ?? "";

/** `id` is the file's; without one, nothing is called an agent that upstream doesn't. The words for what `around` is. */
function wordsOf(
  id: string | undefined,
): (around?: readonly [string, string]) => (prose: string) => string {
  const file = id === undefined ? "" : ours(id);
  const plain = file === "" || NO_AGENTS_FILE.test(file);
  return (around) =>
    plain || around?.some((text) => OTHERS_NAME.test(text))
      ? servers
      : (prose: string) => agents(servers(prose));
}

/** Where the string literal opening at `start` closes, or -1: one that runs past its line is none. */
function stringEnd(code: string, start: number): number {
  for (let at = start + 1; at < code.length; at += 1) {
    if (code[at] === "\\") at += 1;
    else if (code[at] === code[start]) return at;
    else if (code[at] === "\n") return -1;
  }
  return -1;
}

/** Where the bracket opening at `start` closes, past strings, comments and template literals, or -1. */
function bracketEnd(code: string, start: number): number {
  const open = code[start]!;
  const close = open === "(" ? ")" : "}";
  let depth = 0;
  for (let at = start; at < code.length; at += 1) {
    const char = code[at]!;
    if (char === open) depth += 1;
    else if (char === close && --depth === 0) return at;
    else if (char === '"' || char === "'") at = stringEnd(code, at);
    else if (char === "`") at = (literal(code, at)?.end ?? 0) - 1;
    else if (code.startsWith("//", at)) at = code.indexOf("\n", at);
    else if (code.startsWith("/*", at)) at = code.indexOf("*/", at) + 1;
    if (at < 0) return -1;
  }
  return -1;
}

/** The template literal opening at `start`: its text and its placeholders' code, in order, and where it ends; or none. */
function literal(
  code: string,
  start: number,
): {
  readonly parts: ReadonlyArray<{ readonly text: string } | { readonly code: string }>;
  readonly end: number;
} | null {
  const parts: Array<{ readonly text: string } | { readonly code: string }> = [];
  let from = start + 1;
  for (let at = from; at < code.length; at += 1) {
    if (code[at] === "\\") at += 1;
    else if (code[at] === "`") {
      parts.push({ text: code.slice(from, at) });
      return { parts, end: at + 1 };
    } else if (code.startsWith("${", at)) {
      const close = bracketEnd(code, at + 1);
      if (close < 0) return null;
      parts.push({ text: code.slice(from, at) }, { code: code.slice(at + 2, close) });
      at = close;
      from = close + 1;
    }
  }
  return null;
}

/** Whether `at` is in a comment: after a `//` on its line (not a URL's), or in a `/*` not closed yet. */
function commented(code: string, at: number): boolean {
  const line = code.slice(code.lastIndexOf("\n", at) + 1, at);
  return /(?:^|[^:"'`])\/\//.test(line) || code.lastIndexOf("/*", at) > code.lastIndexOf("*/", at);
}

/** GT's tags whose template literal is text a person reads: a string, a message, and a plural's part. */
const TAG = /\b(?:gt|msg|part)\b/g;

/**
 * The text of every gt, msg and part template literal in `code` in the fork's words, the ones in a placeholder too, as
 * PROSE does for a call and a `<T>`: what is inside `${…}` stays code. What a search also finds stays.
 */
function templates(code: string, wordsAt: ReturnType<typeof wordsOf>): string {
  let out = "";
  let done = 0;
  const tags = new RegExp(TAG.source, "g");
  for (let tag = tags.exec(code); tag !== null; tag = tags.exec(code)) {
    let opens = tag.index + tag[0].length;
    if (code[tag.index - 1] === "`" || commented(code, tag.index)) continue;
    if (code[opens] === "(") opens = bracketEnd(code, opens) + 1;
    if (
      opens <= 0 ||
      code[opens] !== "`" ||
      /searchTerms:\s*\[\s*$/.test(code.slice(Math.max(0, tag.index - 40), tag.index)) ||
      /context:\s*"settings search keyword"/.test(code.slice(tag.index, opens))
    ) {
      continue;
    }
    const found = literal(code, opens);
    if (found === null) continue;
    const words = wordsAt([
      code.slice(Math.max(0, tag.index - 60), opens),
      code.slice(found.end, found.end + 160),
    ]);
    const said = found.parts
      .map((part) => ("text" in part ? words(part.text) : `\${${templates(part.code, wordsAt)}}`))
      .join("");
    out += `${code.slice(done, opens)}\`${said}\``;
    done = found.end;
    tags.lastIndex = found.end;
  }
  return out + code.slice(done);
}

/** The names alone (RULES, and the app's as it is shown where DISPLAYED): what `rebrand` does before it puts words. */
export function renamed(text: string, id?: string): string {
  let out =
    id !== undefined && DISPLAYED.test(id.split("?")[0]!)
      ? text.replace(PRODUCT_NAME, DISPLAY_NAME)
      : text;
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}

export function rebrand(text: string, id?: string): string {
  const out = renamed(text, id);
  const wordsAt = wordsOf(id);
  const said = out.replace(PROSE, (found: string, at: number) => {
    const words = wordsAt([
      out.slice(Math.max(0, at - 60), at),
      out.slice(at + found.length, at + found.length + 160),
    ]);
    return found.startsWith("<T")
      ? found
          .split(NOT_TEXT)
          .map((part, index) => (index % 2 === 0 ? words(part) : part))
          .join("")
      : words(found);
  });
  return templates(said, wordsAt);
}

const OWN_SOURCE = /[\\/](?:apps|packages)[\\/].*\.(?:[cm]?[jt]sx?|css|json|html)$/;

/** Our own sources only: a dependency's text, and the notices that must name their authors, stay as they are. */
export function isRebranded(id: string): boolean {
  const file = id.split("?")[0]!;
  return (
    OWN_SOURCE.test(file) &&
    !file.includes("node_modules") &&
    !/[\\/]package\.json$/.test(file) &&
    !/third-party-licen[sc]es?/i.test(file) &&
    !/[\\/]fork[\\/]/.test(file)
  );
}

/**
 * A package.json of our own (not a dependency's, nor the fork's), as code imports it whole: only upstream's addresses change
 * in it. Its names, versions, paths and dependencies stay, since tools resolve by them.
 */
export function isOwnPackage(id: string): boolean {
  const file = id.split("?")[0]!;
  return (
    /[\\/](?:apps|packages)[\\/](?:.*[\\/])?package\.json$/.test(file) &&
    !file.includes("node_modules") &&
    !/[\\/]fork[\\/]/.test(file)
  );
}

/** Upstream's drawings of T3's mark, and the fork's that a built bundle loads in their place, from upstream's own path. */
const STAND_INS: ReadonlyArray<readonly [RegExp, URL]> = [
  [
    /[\\/]apps[\\/]web[\\/]src[\\/]components[\\/]T3Wordmark\.tsx$/,
    new URL("./web/T3Wordmark.tsx", import.meta.url),
  ],
];

/**
 * The source a built bundle loads for a module: the fork's stand-in for upstream's, or null for upstream's own. The stand-in
 * is watched as the module's file, so a build that watches (`dev --share --built`) rebuilds when it changes.
 */
function standIn(
  this: { addWatchFile?: (file: string) => void } | void,
  id: string,
): string | null {
  const file = id.split("?")[0]!;
  const found = STAND_INS.find(([upstream]) => upstream.test(file));
  if (found === undefined) return null;
  const path = NodeURL.fileURLToPath(found[1]);
  this?.addWatchFile?.(path);
  return NodeFS.readFileSync(path, "utf8");
}

export function rebrandPlugin() {
  return {
    name: "invincible:rebrand",
    enforce: "pre" as const,
    // What is built: upstream's tests and its dev server read upstream's words (FORK.md).
    apply: "build" as const,
    load: standIn,
    // GT's compiler hashes each message in a transform of order "pre", which runs before every plain one. Ours is "pre"
    // too and listed first, so GT hashes the words the screen shows, as on the phone (fork/mobile/transformer.cjs).
    transform: {
      order: "pre" as const,
      handler(code: string, id: string) {
        if (isOwnPackage(id)) {
          const out = ADDRESSES.reduce((text, [pattern, to]) => text.replace(pattern, to), code);
          return out === code ? null : { code: out, map: null };
        }
        if (!isRebranded(id)) return null;
        const out = rebrand(code, id);
        return out === code ? null : { code: out, map: null };
      },
    },
    // The page's last word: after the plugins that write its title, which names the app as it is shown.
    transformIndexHtml: {
      order: "post" as const,
      handler: (html: string) => rebrand(html.replace(PRODUCT_NAME, DISPLAY_NAME)),
    },
  };
}

/** A pack config's entries (tsdown takes a list), each with the wording applied first. */
export function rebranded<Entry extends object>(entries: ReadonlyArray<Entry>): Array<Entry> {
  return entries.map((entry) => {
    const plugins = (entry as { readonly plugins?: ReadonlyArray<unknown> }).plugins ?? [];
    return { ...entry, plugins: [rebrandPlugin(), ...plugins] };
  });
}
