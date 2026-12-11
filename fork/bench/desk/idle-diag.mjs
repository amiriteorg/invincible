// idle-diag.mjs <home> <port> <outdir> [thread]: interactive, settle, then 30 s idle with a renderer CPU profile;
// writes the window bounds so census.py can read the backend/desktop spans of the same 30 s.
import * as NodeFS from "node:fs";
import { launch, connect, appPage, stop, sleep } from "./lib.mjs";
const [home, port, outdir, thread] = process.argv.slice(2);
NodeFS.mkdirSync(outdir, { recursive: true });
const { child } = launch(home, Number(port));
try {
  const { browser } = await connect(Number(port));
  const page = await appPage(browser);
  await page.waitForSelector('.ProseMirror[contenteditable="true"]', {
    state: "visible",
    timeout: 60000,
  });
  if (thread) {
    await page.getByText(thread, { exact: true }).first().click();
    await page.waitForFunction(
      () => document.querySelectorAll("[data-timeline-row-id]").length > 0,
    );
  }
  await sleep(15000);
  const cdp = await page.context().newCDPSession(page);
  const net = [];
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent", (e) => net.push(["req", e.request.url.slice(0, 120)]));
  cdp.on("Network.loadingFailed", (e) => net.push(["fail", e.errorText]));
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Profiler.start");
  const a = Date.now();
  await sleep(30000);
  const b = Date.now();
  const { profile } = await cdp.send("Profiler.stop");
  NodeFS.writeFileSync(`${outdir}/renderer-idle.cpuprofile`, JSON.stringify(profile));
  NodeFS.writeFileSync(`${outdir}/window.json`, JSON.stringify({ a, b }));
  NodeFS.writeFileSync(`${outdir}/renderer-net.json`, JSON.stringify(net, null, 0));
} finally {
  await stop(child);
}
