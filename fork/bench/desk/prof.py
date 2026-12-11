# prof.py <cpuprofile>: self time by function and by script URL (non-idle).
import json, sys, collections
p = json.load(open(sys.argv[1])); nodes = {n["id"]: n for n in p["nodes"]}
dt = collections.Counter()
for sid, d in zip(p["samples"], p["timeDeltas"]): dt[sid] += d
total = sum(dt.values()) / 1000
byfn = collections.Counter(); byurl = collections.Counter()
for nid, us in dt.items():
    cf = nodes[nid]["callFrame"]; name = cf["functionName"] or "(anon)"; url = cf["url"].rsplit("/", 1)[-1]
    byfn[f"{name} {url}:{cf['lineNumber']}"] += us / 1000; byurl[url or name] += us / 1000
idle = sum(v for k, v in byurl.items() if k in ("(idle)", "(program)", "(garbage collector)"))
print(f"profile {total:.0f} ms; (idle) {byurl['(idle)']:.0f}; (program) {byurl['(program)']:.0f}; GC {byurl['(garbage collector)']:.0f}")
print("by script:"); [print(f"  {v:8.1f} ms  {k}") for k, v in byurl.most_common(12)]
print("by function:"); [print(f"  {v:8.1f} ms  {k}") for k, v in byfn.most_common(20)]
