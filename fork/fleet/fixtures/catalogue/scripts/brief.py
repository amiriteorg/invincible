"""A stand-in for OpenClone's brief.py, which prints its briefs in this form (fork/fleet/openclone.test.ts)."""

import sys
import tomllib

import catalogue

key, job, *check = sys.argv[1:]
spec = tomllib.loads((catalogue.ROOT / "builds" / f"{key}.toml").read_text())
name, url, licence = catalogue.projects()[spec["project"]]
if int(job) > len(spec["jobs"]):
    sys.exit(f"{key}: there is no job {job}")
print(f"# {'Check a build' if check else 'Improve ' + name}: {key}\n\n{spec['goal']}\n")
if check:
    print(f"It started from {name} ({url}, {licence}).\n")
else:
    print(f"## Start from\n\nThis folder is {name} ({url}), under {licence}. Change it in place.\n")
print("## What it has to do\n")
for number, one in enumerate(spec["jobs"], 1):
    known = "" if check else f" {name} doesn't do this."
    print(f"{number}. {one['does']}{known} Described at {one['source']}")
print(f"\nOnly job {job} was built." if check else f"\n## Rules\n\n- Do only job {job} above, then stop.")
if not check:
    print(f"\nTo start:\n  {spec.get('start', 'true')}", file=sys.stderr)
