# callers.py <cpuprofile> <functionName>: self time of that function by its caller chain (5 frames up).
import json, sys, collections
p = json.load(open(sys.argv[1])); nodes = {n["id"]: n for n in p["nodes"]}; parent = {}
for n in p["nodes"]:
    for c in n.get("children", []): parent[c] = n["id"]
dt = collections.Counter()
for sid, d in zip(p["samples"], p["timeDeltas"]): dt[sid] += d
out = collections.Counter()
for nid, us in dt.items():
    if nodes[nid]["callFrame"]["functionName"] != sys.argv[2]: continue
    chain = []; x = parent.get(nid)
    while x is not None and len(chain) < int(sys.argv[3] if len(sys.argv) > 3 else 6):
        cf = nodes[x]["callFrame"]; chain.append(f"{cf['functionName'] or '(anon)'}@{cf['url'].rsplit('/',2)[-2:][-1]}:{cf['lineNumber']+1}"); x = parent.get(x)
    out[" <- ".join(chain)] += us / 1000
for k, v in out.most_common(8): print(f"{v:7.1f} ms  {k}")
