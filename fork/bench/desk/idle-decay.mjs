// idle-decay.mjs <home> <port> <out.json> [minutes]: after interactive, CPU per process kind in 30 s windows.
import * as NodeFS from "node:fs";
import { launch, connect, appPage, descendants, procInfo, kindOf, stop, sleep } from "./lib.mjs";
const [home, port, out, minutes = "4"] = process.argv.slice(2);
const { child, wall0 } = launch(home, Number(port));
const windows = [];
try {
  const { browser } = await connect(Number(port));
  const page = await appPage(browser);
  await page.waitForSelector('.ProseMirror[contenteditable="true"]', {
    state: "visible",
    timeout: 60000,
  });
  const end = Date.now() + Number(minutes) * 60000;
  let prev = new Map(procInfo(descendants(child.pid)).map((p) => [p.pid, p.cpuSec]));
  let t = Date.now();
  while (Date.now() < end) {
    await sleep(30000);
    const now = procInfo(descendants(child.pid));
    const t2 = Date.now();
    const by = {};
    for (const p of now) {
      const k = kindOf(p.command);
      by[k] = (by[k] ?? 0) + (p.cpuSec - (prev.get(p.pid) ?? 0));
    }
    for (const k in by) by[k] = +((by[k] / ((t2 - t) / 1000)) * 100).toFixed(2);
    windows.push({
      fromS: Math.round((t - wall0) / 1000),
      toS: Math.round((t2 - wall0) / 1000),
      fromMs: t,
      toMs: t2,
      pct: by,
    });
    console.log(JSON.stringify(windows.at(-1)));
    prev = new Map(now.map((p) => [p.pid, p.cpuSec]));
    t = t2;
  }
} finally {
  await stop(child);
  NodeFS.writeFileSync(out, JSON.stringify({ wall0, windows }, null, 1));
}
