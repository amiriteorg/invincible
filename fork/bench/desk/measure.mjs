// measure.mjs <home> <port> <label> <out.json> [--startup-only]
// One launch of the installed app on a scratch HOME: startup, idle CPU + memory, long thread memory,
// keystroke-to-paint in the composer, frame times while wheeling up the long thread.
import * as NodeFS from "node:fs";
import {
  launch,
  connect,
  appPage,
  descendants,
  procInfo,
  kindOf,
  footprints,
  stop,
  sleep,
} from "./lib.mjs";
const [home, portArg, label, out] = process.argv.slice(2);
const startupOnly = process.argv.includes("--startup-only");
const port = Number(portArg);
const IDLE_SETTLE_MS = Number(process.env.IDLE_SETTLE_MS ?? 15000);
const IDLE_SAMPLE_MS = Number(process.env.IDLE_SAMPLE_MS ?? 30000);
const result = { label, at: new Date().toISOString() };
const ms = (x) => Math.round(x);

function snapshotTree(root) {
  const pids = descendants(root);
  const info = procInfo(pids);
  const fp = footprints(pids, `${home}/tmp`).res;
  const byKind = {};
  let total = 0,
    rss = 0,
    cpu = 0;
  for (const p of info) {
    const k = kindOf(p.command);
    const f = fp[p.pid] ?? 0;
    byKind[k] ??= { footprintMiB: 0, rssMiB: 0, cpuSec: 0, n: 0 };
    byKind[k].footprintMiB += f / 1048576;
    byKind[k].rssMiB += p.rssKiB / 1024;
    byKind[k].cpuSec += p.cpuSec;
    byKind[k].n++;
    total += f;
    rss += p.rssKiB * 1024;
    cpu += p.cpuSec;
  }
  for (const k in byKind) {
    byKind[k].footprintMiB = +byKind[k].footprintMiB.toFixed(1);
    byKind[k].rssMiB = +byKind[k].rssMiB.toFixed(1);
  }
  return {
    footprintMiB: +(total / 1048576).toFixed(1),
    rssMiB: +(rss / 1048576).toFixed(1),
    cpuSec: cpu,
    byKind,
    procs: info.length,
  };
}

async function idleCpu(root, windowMs) {
  const pidsA = descendants(root);
  const a = procInfo(pidsA);
  const t = performance.now();
  await sleep(windowMs);
  const b = snapshotTree(root);
  const secs = (performance.now() - t) / 1000;
  const bInfo = procInfo(descendants(root));
  const prev = new Map(a.map((p) => [p.pid, p.cpuSec]));
  const byKind = {};
  let total = 0;
  for (const p of bInfo) {
    const d = p.cpuSec - (prev.get(p.pid) ?? 0);
    const k = kindOf(p.command);
    byKind[k] = (byKind[k] ?? 0) + d;
    total += d;
  }
  for (const k in byKind) byKind[k] = +((byKind[k] / secs) * 100).toFixed(2);
  return {
    pct: +((total / secs) * 100).toFixed(2),
    byKind,
    windowSec: +secs.toFixed(1),
    memoryAtEnd: b,
  };
}

const { child, t0, wall0 } = launch(home, port);
result.wall0 = wall0;
try {
  const { browser, cdpAt } = await connect(port);
  const page = await appPage(browser);
  const pageAt = performance.now();
  await page.waitForSelector('.ProseMirror[contenteditable="true"]', {
    state: "visible",
    timeout: 60000,
  });
  const composerAt = performance.now();
  await page
    .getByText("Bench long", { exact: true })
    .first()
    .waitFor({ state: "visible", timeout: 60000 });
  const sidebarAt = performance.now();
  const nav = await page.evaluate(() => ({
    timeOrigin: performance.timeOrigin,
    fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null,
    dcl: performance.getEntriesByType("navigation")[0]?.domContentLoadedEventEnd ?? null,
    load: performance.getEntriesByType("navigation")[0]?.loadEventEnd ?? null,
    vis: document.visibilityState,
    focus: document.hasFocus(),
    scripts: performance.getEntriesByType("resource").filter((r) => r.initiatorType === "script")
      .length,
    jsHeapMiB: performance.memory
      ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1)
      : null,
  }));
  const originRel = nav.timeOrigin - wall0;
  result.startup = {
    cdpMs: ms(cdpAt - t0),
    pageMs: ms(pageAt - t0),
    rendererNavStartMs: ms(originRel),
    fcpMs: nav.fcp === null ? null : ms(originRel + nav.fcp),
    domContentLoadedMs: nav.dcl === null ? null : ms(originRel + nav.dcl),
    composerVisibleMs: ms(composerAt - t0),
    sidebarThreadsVisibleMs: ms(sidebarAt - t0),
    interactiveMs: ms(Math.max(composerAt, sidebarAt) - t0),
    visibility: nav.vis,
    focus: nav.focus,
  };
  if (startupOnly) {
    result.memoryAtInteractive = snapshotTree(child.pid);
    throw "done";
  }

  await sleep(IDLE_SETTLE_MS);
  result.idle = await idleCpu(child.pid, IDLE_SAMPLE_MS);
  result.idle.jsHeapMiB = await page.evaluate(() =>
    performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
  );

  // Open the long thread.
  const openAt = performance.now();
  await page.getByText("Bench long", { exact: true }).first().click();
  await page.waitForFunction(
    () => document.querySelectorAll("[data-timeline-row-id]").length > 0,
    null,
    { timeout: 30000 },
  );
  result.longThread = { openToRowsMs: ms(performance.now() - openAt) };
  await sleep(5000);
  result.longThread.rows = await page.evaluate(
    () => document.querySelectorAll("[data-timeline-row-id]").length,
  );
  result.longThread.domNodes = await page.evaluate(() => document.getElementsByTagName("*").length);
  result.longThread.memory = snapshotTree(child.pid);
  result.longThread.jsHeapMiB = await page.evaluate(() =>
    performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
  );

  // Probes: rAF frame log; key -> next frame presented (rAF then a posted task); Event Timing; LoAF.
  await page.evaluate(() => {
    const b = { keys: [], frames: [], loaf: [], events: [], rec: false };
    window.__bench = b;
    addEventListener(
      "keydown",
      (e) => {
        const t = e.timeStamp;
        requestAnimationFrame(() => {
          const ch = new MessageChannel();
          ch.port1.onmessage = () => b.keys.push(performance.now() - t);
          ch.port2.postMessage(0);
        });
      },
      true,
    );
    new PerformanceObserver((l) => {
      if (b.rec) for (const e of l.getEntries()) b.loaf.push([e.startTime, e.duration]);
    }).observe({ type: "long-animation-frame" });
    new PerformanceObserver((l) => {
      if (b.rec)
        for (const e of l.getEntries()) b.events.push([e.name, e.duration, e.interactionId ?? 0]);
    }).observe({ type: "event", durationThreshold: 16 });
    b.frameLoop = () => {
      const tick = (ts) => {
        if (!b.rec) return;
        b.frames.push(ts);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
  });
  // Display refresh: median rAF interval over an idle second.
  await page.evaluate(() => {
    window.__bench.rec = true;
    window.__bench.frames = [];
    window.__bench.frameLoop();
  });
  await sleep(1000);
  const idleFrames = await page.evaluate(() => {
    const b = window.__bench;
    b.rec = false;
    return b.frames;
  });
  const iv = (f) => f.slice(1).map((x, i) => x - f[i]);
  const med = (a) => {
    const s = [...a].sort((x, y) => x - y);
    return s.length ? s[Math.floor(s.length / 2)] : null;
  };
  const pct = (a, p) => {
    const s = [...a].sort((x, y) => x - y);
    return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null;
  };
  const vsync = med(iv(idleFrames));
  result.vsyncMs = vsync && +vsync.toFixed(2);

  // Typing.
  const composer = page.locator('.ProseMirror[contenteditable="true"]').first();
  await composer.click();
  await sleep(500);
  await page.evaluate(() => {
    const b = window.__bench;
    b.keys = [];
    b.events = [];
    b.loaf = [];
    b.rec = true;
  });
  for (const ch of "check the helpers now") {
    await page.keyboard.press(ch === " " ? "Space" : ch);
    await sleep(120);
  }
  await sleep(300);
  const typed = await page.evaluate(() => {
    const b = window.__bench;
    b.rec = false;
    return { keys: b.keys, events: b.events, loaf: b.loaf };
  });
  result.typing = {
    n: typed.keys.length,
    medianMs: +med(typed.keys).toFixed(1),
    p90Ms: +pct(typed.keys, 0.9).toFixed(1),
    maxMs: +Math.max(...typed.keys).toFixed(1),
    // Event Timing: input to the frame presented, 8 ms granularity, only entries >= 16 ms reported.
    keydownPresentedMedianMs: (() => {
      const d = typed.events.filter((e) => e[0] === "keydown").map((e) => e[1]);
      return d.length
        ? med(d.concat(Array(Math.max(0, typed.keys.length - d.length)).fill(16)))
        : 16;
    })(),
    keydownPresentedMaxMs: Math.max(
      16,
      ...typed.events.filter((e) => e[0] === "keydown").map((e) => e[1]),
    ),
    keydownOver16: typed.events.filter((e) => e[0] === "keydown").length,
    loafMs: ms(typed.loaf.reduce((s, e) => s + e[1], 0)),
  };
  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Backspace");
  await sleep(300);

  // Scroll: load history until 9000 px scrollable, then wheel up 25 x 240 px.
  const sc = page.locator(".messages-timeline-scroll").first();
  for (let i = 0; i < 40; i++) {
    const s = await sc.evaluate((e) => e.scrollHeight - e.clientHeight);
    if (s >= 9000) break;
    await sc.evaluate((e) => {
      e.scrollTop = 0;
    });
    await sleep(500);
    const more = page.getByText(/^Load(ing)? earlier turns/);
    if (await more.count())
      await more
        .first()
        .click({ timeout: 1000 })
        .catch(() => {});
    await sleep(700);
    if ((await sc.evaluate((e) => e.scrollHeight - e.clientHeight)) <= s && !(await more.count()))
      break;
  }
  result.scroll = { scrollablePx: ms(await sc.evaluate((e) => e.scrollHeight - e.clientHeight)) };
  await sc.evaluate((e) => {
    e.scrollTop = e.scrollHeight;
  });
  await sleep(800);
  const box = await sc.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const before = await sc.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop);
  await page.evaluate(() => {
    const b = window.__bench;
    b.frames = [];
    b.loaf = [];
    b.events = [];
    b.rec = true;
    b.frameLoop();
  });
  for (let i = 0; i < 25; i++) {
    await page.mouse.wheel(0, -240);
    await sleep(16);
  }
  await sleep(400);
  const sf = await page.evaluate(() => {
    const b = window.__bench;
    b.rec = false;
    return { frames: b.frames, loaf: b.loaf };
  });
  const after = await sc.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop);
  const intervals = iv(sf.frames);
  let dropped = 0;
  for (const x of intervals) dropped += Math.max(0, Math.round(x / vsync) - 1);
  result.scroll = {
    ...result.scroll,
    travelledPx: ms(after - before),
    frames: sf.frames.length,
    frameMedianMs: +med(intervals).toFixed(1),
    frameP95Ms: +pct(intervals, 0.95).toFixed(1),
    frameMaxMs: +Math.max(...intervals).toFixed(1),
    droppedPct: +((dropped / (dropped + intervals.length)) * 100).toFixed(1),
    loafMs: ms(sf.loaf.reduce((s, e) => s + e[1], 0)),
  };
  result.idleLong = await idleCpu(child.pid, Number(process.env.IDLE_LONG_MS ?? 15000));
  delete result.idleLong.memoryAtEnd.byKind;
} catch (e) {
  if (e !== "done") {
    result.error = String(e?.stack ?? e);
  }
} finally {
  await stop(child);
  NodeFS.writeFileSync(out, JSON.stringify(result, null, 1));
  console.log(
    JSON.stringify({
      label,
      startup: result.startup,
      idle: result.idle && { pct: result.idle.pct, mem: result.idle.memoryAtEnd.footprintMiB },
      typing: result.typing,
      scroll: result.scroll,
      err: result.error?.slice(0, 300),
    }),
  );
  // A failed measurement fails the run, so run-baseline.sh stops before measuring a relaunch against it.
  if (result.error !== undefined) process.exitCode = 1;
}
