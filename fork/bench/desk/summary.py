# summary.py <dir> [prefix...]: median [min-max] (n, the runs that reported it) of each metric over <dir>/<prefix>-*.json.
import json, sys, glob, statistics
d = sys.argv[1]; prefixes = sys.argv[2:] or ["first", "relaunch"]
M = [
 ("startup: renderer first paint ms", lambda r: r["startup"]["fcpMs"]),
 ("startup: interactive (composer+sidebar) ms", lambda r: r["startup"]["interactiveMs"]),
 ("idle CPU % (all procs, 30 s)", lambda r: r["idle"]["pct"]),
 ("idle CPU % backend", lambda r: r["idle"]["byKind"].get("backend")),
 ("idle CPU % renderer", lambda r: r["idle"]["byKind"].get("renderer")),
 ("idle CPU % main", lambda r: r["idle"]["byKind"].get("main")),
 ("idle CPU % gpu", lambda r: r["idle"]["byKind"].get("gpu")),
 ("idle footprint MiB total", lambda r: r["idle"]["memoryAtEnd"]["footprintMiB"]),
 ("idle footprint MiB backend", lambda r: r["idle"]["memoryAtEnd"]["byKind"]["backend"]["footprintMiB"]),
 ("idle footprint MiB renderer", lambda r: r["idle"]["memoryAtEnd"]["byKind"]["renderer"]["footprintMiB"]),
 ("idle footprint MiB main", lambda r: r["idle"]["memoryAtEnd"]["byKind"]["main"]["footprintMiB"]),
 ("idle footprint MiB gpu", lambda r: r["idle"]["memoryAtEnd"]["byKind"]["gpu"]["footprintMiB"]),
 ("idle RSS MiB total", lambda r: r["idle"]["memoryAtEnd"]["rssMiB"]),
 ("renderer JS heap MiB idle", lambda r: r["idle"]["jsHeapMiB"]),
 ("long thread: open to rows ms", lambda r: r["longThread"]["openToRowsMs"]),
 ("long thread: footprint MiB total", lambda r: r["longThread"]["memory"]["footprintMiB"]),
 ("long thread: footprint MiB renderer", lambda r: r["longThread"]["memory"]["byKind"]["renderer"]["footprintMiB"]),
 ("long thread: JS heap MiB", lambda r: r["longThread"]["jsHeapMiB"]),
 ("long thread: DOM nodes", lambda r: r["longThread"]["domNodes"]),
 ("key->next frame ms (median of 21)", lambda r: r["typing"]["medianMs"]),
 ("key->next frame ms (p90)", lambda r: r["typing"]["p90Ms"]),
 ("key->presented ms (Event Timing median)", lambda r: r["typing"]["keydownPresentedMedianMs"]),
 ("scroll: frame median ms", lambda r: r["scroll"]["frameMedianMs"]),
 ("scroll: frame p95 ms", lambda r: r["scroll"]["frameP95Ms"]),
 ("scroll: frame max ms", lambda r: r["scroll"]["frameMaxMs"]),
 ("scroll: dropped frames %", lambda r: r["scroll"]["droppedPct"]),
 ("scroll: LoAF ms", lambda r: r["scroll"]["loafMs"]),
 ("idle CPU % with long thread open (15 s)", lambda r: r["idleLong"]["pct"]),
]
runs = {p: [json.load(open(f)) for f in sorted(glob.glob(f"{d}/{p}-*.json"))] for p in prefixes}
print("| metric | " + " | ".join(f"{p} ({len(runs[p])} runs)" for p in prefixes) + " |")
print("|---|" + "---|" * len(prefixes))
for name, f in M:
    cells = []
    for p in prefixes:
        v = []
        for r in runs[p]:
            try:
                x = f(r)
                if x is not None: v.append(x)
            except Exception: pass
        cells.append(f"{statistics.median(v):g} [{min(v):g}–{max(v):g}] (n={len(v)})" if v else "— (n=0)")
    print(f"| {name} | " + " | ".join(cells) + " |")
for p in prefixes:
    errs = [r["label"] for r in runs[p] if "error" in r]
    if errs: print("errors:", errs)
