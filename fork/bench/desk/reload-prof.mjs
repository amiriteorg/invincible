// reload-prof.mjs <home> <port> <outdir> <n>: with the backend up, reload the window n times; time to composer and a CPU profile of the last.
import * as NodeFS from "node:fs";
import { launch, connect, appPage, stop, sleep } from "./lib.mjs";
const [home, port, outdir, n] = process.argv.slice(2);
NodeFS.mkdirSync(outdir, { recursive: true });
const { child } = launch(home, Number(port));
const times = [];
try {
  const { browser } = await connect(Number(port));
  const page = await appPage(browser);
  await page.waitForSelector('.ProseMirror[contenteditable="true"]', {
    state: "visible",
    timeout: 60000,
  });
  await sleep(8000);
  const cdp = await page.context().newCDPSession(page);
  for (let i = 0; i < Number(n); i++) {
    const last = i === Number(n) - 1;
    if (last) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      await cdp.send("Profiler.start");
    }
    const t = performance.now();
    await page.reload({ waitUntil: "commit" });
    await page.waitForSelector('.ProseMirror[contenteditable="true"]', {
      state: "visible",
      timeout: 60000,
    });
    await page.getByText("Bench long", { exact: true }).first().waitFor({ state: "visible" });
    times.push(Math.round(performance.now() - t));
    if (last) {
      await sleep(1000);
      const { profile } = await cdp.send("Profiler.stop");
      NodeFS.writeFileSync(`${outdir}/reload.cpuprofile`, JSON.stringify(profile));
    }
    await sleep(3000);
  }
} finally {
  await stop(child);
  NodeFS.writeFileSync(`${outdir}/reload-times.json`, JSON.stringify(times));
  console.log("reload->interactive ms", times);
}
