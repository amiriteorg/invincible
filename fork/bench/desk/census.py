# census.py <trace.ndjson> <from_unix_ms> <to_unix_ms>: root spans started in the window, by name: count, total ms.
import json, sys, collections
path, a, b = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])
c = collections.defaultdict(lambda: [0, 0.0]); allc = collections.defaultdict(lambda: [0, 0.0])
for line in open(path):
    try: j = json.loads(line)
    except Exception: continue
    if j.get("type") != "effect-span": continue
    s = int(j["startTimeUnixNano"]) / 1e6
    if not (a <= s <= b): continue
    allc[j["name"]][0] += 1; allc[j["name"]][1] += j["durationMs"]
    if j.get("parentSpanId") is None: c[j["name"]][0] += 1; c[j["name"]][1] += j["durationMs"]
print(f"window {(b-a)/1000:.0f}s; root spans {sum(v[0] for v in c.values())}, all spans {sum(v[0] for v in allc.values())}")
for n, (k, d) in sorted(c.items(), key=lambda x: -x[1][0])[:25]: print(f"  root {k:5d} {d:9.0f}ms  {n}")
for n, (k, d) in sorted(allc.items(), key=lambda x: -x[1][0])[:15]: print(f"  any  {k:5d} {d:9.0f}ms  {n}")
