# Desk performance harness

Measures the installed Mac app (or `BENCH_APP`) on a scratch HOME: nothing of the owner's is read or written. Each
launch gets its own HOME, `INVAPP_HOME`, TMPDIR (the backend's compile cache lives there), mock keychain and updates
off, with a debugging port for the measurements. Run the commands from the repository root. Each script that makes a
folder wants a new one and refuses one that exists, so nothing is ever replaced or removed.

1. Seed a home with one long replayed thread (the checkout's server from source, the free replay agent):
   `fork/bench/desk/seed.sh <dir> 30`, then disable its replay agent so no agent starts with the app:
   `python3 -c 'import json,sys;p=sys.argv[1];s=json.load(open(p));s["providerInstances"]["devReplay"]["enabled"]=False;json.dump(s,open(p,"w"))' <dir>/home/.invincible-app/userdata/settings.json`
   and `rm -f <dir>/home/.invincible-app/userdata/server-runtime.json`.
2. Baseline: `PRISTINE=<dir>/home fork/bench/desk/run-baseline.sh <out> 5`, then `python3 fork/bench/desk/summary.py <out>`.
   Each round copies the home (APFS clone) and launches twice: a first launch on a fresh profile, then a relaunch.
3. Startup phases: `node fork/bench/desk/measure.mjs <home> <port> <label> <out.json> --startup-only` on fresh copies
   named `<d>/h<i>` with results `<d>/r<i>.json`, then `python3 fork/bench/desk/breakdown.py <d> <n>` (from the app's own
   desktop and server traces).
4. Diagnostics: `idle-decay.mjs` (CPU per process kind in 30 s windows), `idle-diag.mjs` (renderer CPU profile and
   network while idle), `reload-prof.mjs` (renderer boot with the backend up), `server-prof.sh` (the server from source
   under `--cpu-prof`; `prof2.py` splits its time into upstream, fork-edited and fork-added files), `census.py` (spans
   in a window), `callers.py` (who calls a function in a profile), `asar.cjs` (list or read an app.asar).

Keystroke latency is keydown to the next frame's task (rAF then a posted message), plus Event Timing's
input-to-presentation (8 ms steps, only entries of 16 ms or more). Scroll is 25 wheel ticks of 240 px up the long
thread with its history loaded, frame intervals from rAF. On a loaded machine compare A and B alternately, and say the
load average (run-baseline.sh records it per round).
