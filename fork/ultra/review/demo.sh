#!/usr/bin/env bash
# demo.sh: the App Review zone's one project, a small to-do module with its tests, for a reviewer to try the agent on. As
# root on Ultra, once the zone answers (extras.sh): `bash fork/ultra/review/demo.sh`.
#
# It is made in the zone's projects folder as the zone's user: plain JavaScript with Node's own test runner (`npm test`
# needs nothing installed), a local git repository with no remote, and no secret of any kind. Then it is added as a
# project of the zone's server. A run again changes nothing that is there.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=fork/ultra/review/vars.sh
. "$HERE/vars.sh"
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
id "$REVIEW_USER" > /dev/null 2>&1 || { echo "no $REVIEW_USER: setup.sh first (README.md)" >&2; exit 1; }
demo="$REVIEW_HOME/projects/demo"

if ! as_zone test -d "$demo/.git"; then
  as_zone sh -euc '
    demo=$1
    mkdir -p "$demo/src" "$demo/test"
    cd "$demo"
    cat > README.md << "EOF"
# Demo

A small to-do list module and its tests. Ask the agent to add a feature (due dates, say), to explain the code, or to
write a test, then run `npm test`.
EOF
    cat > package.json << "EOF"
{
  "name": "demo",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test"
  }
}
EOF
    cat > src/todo.js << "EOF"
/** A to-do list: items with a title, done or not. */
export function createList() {
  return [];
}

export function add(list, title) {
  const trimmed = title.trim();
  if (trimmed === "") throw new Error("a to-do needs a title");
  return [...list, { title: trimmed, done: false }];
}

export function complete(list, title) {
  return list.map((item) => (item.title === title ? { ...item, done: true } : item));
}

export function remaining(list) {
  return list.filter((item) => !item.done);
}
EOF
    cat > test/todo.test.js << "EOF"
import assert from "node:assert/strict";
import test from "node:test";

import { add, complete, createList, remaining } from "../src/todo.js";

test("an added to-do is remaining until it is completed", () => {
  const list = add(add(createList(), "Write the report"), "Water the plants");
  assert.deepEqual(remaining(list).map((item) => item.title), ["Write the report", "Water the plants"]);
  assert.deepEqual(remaining(complete(list, "Water the plants")).map((item) => item.title), ["Write the report"]);
});

test("a to-do needs a title", () => {
  assert.throws(() => add(createList(), "   "), /needs a title/);
});
EOF
    git init --quiet --initial-branch=main
    git add README.md package.json src/todo.js test/todo.test.js
    git -c user.name="App Review" -c user.email=review@invalid commit --quiet -m "A to-do list module and its tests"
  ' demo "$demo"
fi
# A project of the zone's server, once: the zone's command runs as its user (in a session of its own, as as_zone runs
# things), and refuses a path it has already.
if ! added=$(setsid --wait "/usr/local/bin/invapp-$REVIEW_ZONE" project add "$demo" --title "Demo" 2>&1); then
  grep -qF "An active project already exists for '$demo'" <<< "$added" || { echo "$added" >&2; exit 1; }
fi
echo "the demo project is in $demo; next: tunnel.sh (README.md)"
