# prof2.py <cpuprofile> <fork-files.txt> [from_us to_us]: self time by file, files the fork added (A) or edited (M) marked;
# totals for fork-added, fork-edited, upstream, node internals, idle/GC.
import json, sys, collections
p = json.load(open(sys.argv[1])); nodes = {n["id"]: n for n in p["nodes"]}
status = {}
for line in open(sys.argv[2]):
    parts = line.rstrip("\n").split("\t")
    if len(parts) >= 2: status[parts[-1]] = parts[0][0]
import os
root = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")) + "/"
lo = float(sys.argv[3]) if len(sys.argv) > 3 else None; hi = float(sys.argv[4]) if len(sys.argv) > 4 else None
t = p["startTime"]; byfile = collections.Counter(); byfn = collections.Counter(); cls = collections.Counter()
for sid, d in zip(p["samples"], p["timeDeltas"]):
    t += d
    if lo is not None and not (lo <= t <= hi): continue
    cf = nodes[sid]["callFrame"]; url = cf["url"].replace("file://", "")
    rel = url[len(root):] if url.startswith(root) else url
    if rel.startswith("node_modules/") or "/node_modules/" in rel:
        i = rel.rfind("node_modules/"); pkg = rel[i+13:].split("/"); key = "npm:" + "/".join(pkg[:2] if pkg[0].startswith("@") else pkg[:1]); c = "npm deps"
    elif rel == "": key = cf["functionName"] or "(native)"; c = "idle/gc/program" if key in ("(idle)", "(garbage collector)", "(program)") else "native/runtime"
    elif rel.startswith("node:"): key = rel; c = "node internals"
    else:
        key = rel; s = status.get(rel)
        c = "fork-added" if s == "A" or rel.startswith("fork/") or "/fork/" in rel else ("fork-edited upstream" if s == "M" else "upstream")
        if c != "upstream": key = f"[{c}] {rel}"
    byfile[key] += d / 1000; cls[c] += d / 1000
    byfn[f"{cf['functionName'] or '(anon)'}  {key}:{cf['lineNumber']+1}"] += d / 1000
tot = sum(cls.values())
print(f"total {tot:.0f} ms"); [print(f"  {v:8.0f} ms {v/tot*100:5.1f}%  {k}") for k, v in cls.most_common()]
print("by file:"); [print(f"  {v:8.1f} ms  {k}") for k, v in byfile.most_common(25)]
print("fork files:"); [print(f"  {v:8.1f} ms  {k}") for k, v in byfile.most_common() if k.startswith("[fork")][:15]
print("by function:"); [print(f"  {v:8.1f} ms  {k}") for k, v in byfn.most_common(15)]
