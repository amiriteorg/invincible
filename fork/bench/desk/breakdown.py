# breakdown.py <dir> <n>: per run, phases relative to spawn from the desktop + server traces of bd/h<i>.
import json, statistics, sys
d, n = sys.argv[1], int(sys.argv[2])
def spans(path, w0):
    out = []
    for line in open(path):
        try: j = json.loads(line)
        except Exception: continue
        if j.get("type") != "effect-span": continue
        s = int(j["startTimeUnixNano"]) / 1e6 - w0
        if s < -1000: continue
        out.append((s, j["durationMs"], j["name"], (j.get("attributes") or {}).get("service.name")))
    return sorted(out)
rows = {}
for i in range(1, n + 1):
    r = json.load(open(f"{d}/r{i}.json")); w0 = r["wall0"]; st = r["startup"]
    ds = spans(f"{d}/h{i}/.invincible-app/userdata/logs/desktop.trace.ndjson", w0)
    ss = [x for x in spans(f"{d}/h{i}/.invincible-app/userdata/logs/server.trace.ndjson", w0) if x[3] != "t3code-server" and x[0] > 0]
    first = lambda name: next((x for x in ds if x[2] == name), None)
    pr = first("desktop.backendProcess.probeReadiness"); win = first("desktop.window.createWindow"); tok = first("clientRuntime.authorization.bootstrapRemoteBearerSession")
    sstart = next((x for x in ss if x[2] == "server.startup"), None)
    vals = {
      "main JS up (desktop.startup span)": first("desktop.startup")[0],
      "window created": win[0],
      "backend spawned (probe starts)": pr[0],
      "backend first span (modules loaded)": ss[0][0],
      "server.startup span begins": sstart[0] if sstart else None,
      "backend ready (probe ends)": pr[0] + pr[1],
      "renderer first paint": st["fcpMs"],
      "token exchanged (bearer session ends)": tok[0] + tok[1] if tok else None,
      "interactive": st["interactiveMs"],
    }
    for k, v in vals.items(): rows.setdefault(k, []).append(v)
print("| phase (ms from spawn) | median [min–max], n=%d |" % n); print("|---|---|")
for k, v in rows.items():
    v = [x for x in v if x is not None]
    print(f"| {k} | {statistics.median(v):.0f} [{min(v):.0f}–{max(v):.0f}] (n={len(v)}) |" if v else f"| {k} | — (n=0) |")
