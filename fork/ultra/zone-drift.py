#!/usr/bin/env python3
# A zone's settings against the versioned policy (fork/ultra/zone-policy.json): each key the policy lists, ok or drift,
# with the value the zone has. Run with python3 -I as the zone's own user, so root opens nothing in a folder the zone owns:
#
#   runuser -u invz-<zone> -- python3 -I fork/ultra/zone-drift.py <zone> [--strict]
#
# It reads, of the zone, the listed keys alone: of its settings.json (~/.invincible-app/userdata), of its unit's environment
# (systemctl show invz-<zone>), and of its user's global git config; and of the machine, those of the managed policy
# (/etc/invincible-app/policy.json, root's, one for every zone). It prints nothing else of them. It only reports: the
# exit is 0 whatever drifts, unless --strict, which exits 1 on any drift. A settings key the file leaves out is drift too,
# with the server's default in force, since pinning a value is what the policy is for. --policy, --settings, --gitconfig,
# --managed-policy and --unit-environment stand in for the real ones, as the test does (fork/ultra/zone-drift.test.ts).
#
# The MCP gateway is pinned there because its setting is gone: a server has it on unless the managed policy turns it off.
# The policy says so in the older way, a lock of mcpGatewayEnabled, which every release takes. The newer
# "limits": {"mcpGateway": false} stops a release from before the setting went: it refuses a policy it can't enforce.
#
# A key or variable whose name says secret (SECRET_NAME) is only ever "set" or "unset", in the policy and in what this
# prints: the policy may hold nothing else for it, and its value is never printed. Of the unit's environment it prints the
# listed variables' values alone, never the rest. A value off the policy is printed only when short and plain (PLAIN), a
# list entry only in the list's own shape; anything else is told by its kind and length. It reads settings.json as the
# server does (fromLenientJson: a BOM, comments, trailing commas), compares JSON values by their JSON type (true is never
# 1), and reads the zone's own settings and git config only as the zone's user, invz-<zone>.
import argparse
import json
import os
import pathlib
import pwd
import re
import shlex
import subprocess
import sys

MISSING = object()
SECRET_NAME = re.compile(r"key|token|secret|password|credential|auth", re.IGNORECASE)
PRESENCE = ("set", "unset")
PLAIN = re.compile(r"[\w.:/@*+-]{1,60}")
# As fork/ultra's pull request list allows them (packages/source-control-github/src/server/gitHubRepositoryResolution.ts).
LISTED = re.compile(r"(?:[a-z0-9][a-z0-9.-]*(?::\d+)?/)?[\w.-]+/(?:\*|(?![\w.-]*\.git$)[\w.-]+)", re.IGNORECASE)
STRING = r'("(?:[^"\\]|\\.)*")'


def lenient_json(text):
    """JSON as the server's fromLenientJson reads it (packages/shared/src/schemaJson.ts)."""
    if text.startswith("\ufeff"):
        text = text[1:]
    text = re.sub(STRING + r"|//[^\r\n]*|/\*[\s\S]*?\*/", lambda m: m.group(1) or " ", text)
    text = re.sub(
        STRING + r"|([\[{]\s*,)|,(\s*[}\]])",
        lambda m: m.group(0) if m.group(1) or m.group(2) else (m.group(3) or ""),
        text,
    )

    def constant(name):
        raise ValueError(f"{name} is not JSON")

    return json.loads(text, parse_constant=constant)


def same(a, b):
    """Equal as JSON values: a boolean only to a boolean, a number to a number of the same value."""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a == b
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
    return type(a) is type(b) and a == b


def shown(value):
    """A value this report may print: a JSON scalar or a short, plain string; else its kind."""
    if value is None or isinstance(value, (bool, int, float)):
        return json.dumps(value)
    if isinstance(value, str):
        return json.dumps(value) if PLAIN.fullmatch(value) else f"a string of {len(value)} characters"
    return f"a list of {len(value)}" if isinstance(value, list) else "an object"


def shown_entries(values, shape):
    """Entries in their own shape, by name, and a count of the rest."""
    named = sorted(value for value in set(values) if shape.fullmatch(value))
    others = len(set(values)) - len(named)
    return ", ".join(named + ([f"+{others} of another shape"] if others else []))


def fail(message):
    print(f"zone-drift: {message}", file=sys.stderr)
    sys.exit(2)


def setting(settings, key):
    """A dot path's value in the settings, or MISSING."""
    value = settings
    for part in key.split("."):
        if not isinstance(value, dict) or part not in value:
            return MISSING
        value = value[part]
    return value


def unit_environment(text):
    """The unit's Environment= assignments, as systemctl show prints them."""
    pairs = {}
    for word in shlex.split(text):
        name, sep, value = word.partition("=")
        if sep:
            pairs[name] = value
    return pairs


def git_values(key, gitconfig, home):
    """Every value of a git config key, each whole and those of included files too, as the server reads them; None when
    the config can't be read."""
    scope = ["--file", gitconfig] if gitconfig else ["--global"]
    result = subprocess.run(
        ["git", "config", "-z", "--includes", *scope, "--get-all", key],
        capture_output=True,
        text=True,
        env={"HOME": home, "PATH": os.environ.get("PATH", "/usr/bin:/bin"), "GIT_CONFIG_NOSYSTEM": "1"},
        check=False,
    )
    if result.returncode == 1:
        return []
    if result.returncode != 0:
        return None
    return [value for value in result.stdout.split("\0") if value]


def main():
    parser = argparse.ArgumentParser(prog="zone-drift.py", description="A zone's settings against its policy.")
    parser.add_argument("zone")
    parser.add_argument("--policy", default=str(pathlib.Path(__file__).with_name("zone-policy.json")))
    parser.add_argument("--settings")
    parser.add_argument("--gitconfig")
    parser.add_argument("--managed-policy", default="/etc/invincible-app/policy.json")
    parser.add_argument("--unit-environment")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z0-9]+", args.zone):
        fail(f"bad zone name: {args.zone!r}")
    try:
        policy = json.loads(pathlib.Path(args.policy).read_text())[args.zone]
    except (OSError, ValueError) as error:
        fail(f"the policy can't be read: {error}")
    except KeyError:
        fail(f"no zone {args.zone} in {args.policy}")
    for section in ("settings", "managed", "unit", "git"):
        for name, wanted in policy.get(section, {}).items():
            if SECRET_NAME.search(name) and wanted not in PRESENCE:
                fail(f'the policy\'s {section} {name} names a secret: write "set" or "unset", never a value')

    account = pwd.getpwuid(os.getuid())
    home = account.pw_dir
    # The zone names the policy and the unit; the account names whose settings and git config are read.
    if (args.settings is None or args.gitconfig is None) and account.pw_name != f"invz-{args.zone}":
        fail(f"run as invz-{args.zone}, whose settings and git config these are, not {account.pw_name}")
    settings_path = pathlib.Path(args.settings or f"{home}/.invincible-app/userdata/settings.json")
    try:
        settings = lenient_json(settings_path.read_text())
        settings_error = None
    except FileNotFoundError:
        settings, settings_error = {}, None
    except (OSError, ValueError):
        settings, settings_error = {}, "settings.json can't be read"
    if args.unit_environment is not None:
        environment = unit_environment(args.unit_environment)
    else:
        unit = subprocess.run(
            ["systemctl", "show", f"invz-{args.zone}.service", "--property=Environment", "--value"],
            capture_output=True,
            text=True,
            check=False,
        )
        environment = unit_environment(unit.stdout) if unit.returncode == 0 else None

    lines, drifted = [], 0

    def report(ok, text):
        nonlocal drifted
        drifted += not ok
        lines.append(f"{'ok   ' if ok else 'drift'}  {text}")

    def presence(section, name, present, wanted):
        have = "set" if present else "unset"
        if have == wanted:
            report(True, f"{section} {name} is {have}")
        else:
            report(False, f"{section} {name} is {have}; the policy says {wanted}")

    for key, wanted in policy.get("settings", {}).items():
        value = setting(settings, key)
        if settings_error is not None and SECRET_NAME.search(key):
            report(False, f"settings {key}: {settings_error}; the policy says {wanted}")
        elif SECRET_NAME.search(key):
            presence("settings", key, value not in (MISSING, None, ""), wanted)
        elif settings_error is not None:
            report(False, f"settings {key}: {settings_error}; the policy says {json.dumps(wanted)}")
        elif value is MISSING:
            report(False, f"settings {key} is unset (the server's default); the policy says {json.dumps(wanted)}")
        elif same(value, wanted):
            report(True, f"settings {key} = {json.dumps(value)}")
        else:
            report(False, f"settings {key} = {shown(value)}; the policy says {json.dumps(wanted)}")

    managed, managed_error = {}, None
    if policy.get("managed"):
        try:
            managed = json.loads(pathlib.Path(args.managed_policy).read_text())
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            managed_error = "the managed policy can't be read"
    for key, wanted in policy.get("managed", {}).items():
        value = setting(managed, key)
        if managed_error is not None:
            report(False, f"managed {key}: {managed_error}; the policy says {json.dumps(wanted)}")
        elif SECRET_NAME.search(key):
            presence("managed", key, value not in (MISSING, None, ""), wanted)
        elif value is MISSING:
            report(False, f"managed {key} is unset; the policy says {json.dumps(wanted)}")
        elif same(value, wanted):
            report(True, f"managed {key} = {json.dumps(value)}")
        else:
            report(False, f"managed {key} = {shown(value)}; the policy says {json.dumps(wanted)}")

    for name, wanted in policy.get("unit", {}).items():
        if SECRET_NAME.search(name):
            if environment is None:
                report(False, f"unit {name}: the unit's environment can't be read; the policy says {wanted}")
            else:
                presence("unit", name, bool(environment.get(name)), wanted)
            continue
        wanted_set = sorted(set(wanted))
        if environment is None:
            report(False, f"unit {name}: the unit's environment can't be read; the policy says {', '.join(wanted_set)}")
        elif name not in environment:
            report(False, f"unit {name} is unset; the policy says {', '.join(wanted_set)}")
        else:
            # As the server reads them (packages/shared/src/FeatureFlags.ts): split on commas only, each name trimmed.
            have = sorted(set(part.strip() for part in environment[name].split(",") if part.strip()))
            if have == wanted_set:
                report(True, f"unit {name} = {', '.join(have)}")
            else:
                report(False, f"unit {name} = {shown_entries(have, PLAIN) or '(empty)'}; the policy says {', '.join(wanted_set)}")

    for key, wanted in policy.get("git", {}).items():
        have = git_values(key, args.gitconfig, home)
        if SECRET_NAME.search(key):
            if have is None:
                report(False, f"git {key}: the git config can't be read; the policy says {wanted}")
            else:
                presence("git", key, bool(have), wanted)
            continue
        wanted_set = sorted(set(wanted))
        if have is None:
            report(False, f"git {key}: the git config can't be read; the policy says {', '.join(wanted_set)}")
        elif sorted(set(have)) == wanted_set:
            report(True, f"git {key} = {', '.join(wanted_set)}")
        else:
            report(False, f"git {key} = {shown_entries(have, LISTED) or 'unset'}; the policy says {', '.join(wanted_set)}")

    lines.append(f"zone {args.zone}: {drifted} of {len(lines)} drift from the policy")
    print("\n".join(lines))
    sys.exit(1 if args.strict and drifted else 0)


if __name__ == "__main__":
    main()
