/*
 * Runs the BUILT package in a headless browser under a strict content security
 * policy. Not part of `npm test`: Playwright is not a dependency of this package.
 * Point PLAYWRIGHT_PACKAGE at an installed `playwright` directory:
 *
 *   PLAYWRIGHT_PACKAGE=/path/to/node_modules/playwright node scripts/browser-check.mjs
 */
import { createReadStream, existsSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { PLAYWRIGHT_PACKAGE } = process.env;
if (!PLAYWRIGHT_PACKAGE) throw new Error("Set PLAYWRIGHT_PACKAGE to an installed playwright directory.");
const playwright = createRequire(import.meta.url)(PLAYWRIGHT_PACKAGE);

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

// A second origin that answers without CORS headers.
const other = createServer((_, res) => res.writeHead(200, { "content-type": "audio/wav" }).end(Buffer.alloc(64)));
const otherPort = await listen(other);

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/" || url.pathname === "/no-microphone") {
    res.writeHead(200, {
      "content-type": "text/html",
      "content-security-policy": `default-src 'none'; script-src 'self'; connect-src 'self' http://127.0.0.1:${otherPort}; media-src 'self' http://127.0.0.1:${otherPort}`,
      "permissions-policy": url.pathname === "/" ? "microphone=(self)" : "microphone=()",
    });
    res.end('<!doctype html><title>check</title><button>go</button><script type="module" src="/scripts/browser-page.js"></script>');
    return;
  }
  const file = join(root, normalize(url.pathname));
  if (!/^[/](dist|scripts)[/][\w.-]+[.]js$/.test(url.pathname) || !existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": "text/javascript" });
  createReadStream(file).pipe(res);
});
const base = `http://localhost:${await listen(server)}`;

const browser = await playwright.chromium.launch({
  headless: true,
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=document-user-activation-required"],
});
let failed = 0;
function report(name, result, ok) {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name} ${JSON.stringify(result)}`);
}
async function page(path = "/") {
  const p = await browser.newPage();
  p.on("pageerror", (e) => report("page error", String(e), false));
  await p.goto(base + path);
  await p.waitForFunction(() => window.ready);
  return p;
}
const near = (a, b, share) => Math.abs(a / b - 1) < share;

try {
  console.log(`chromium ${browser.version()}`);
  let p = await page();
  const offline = await p.evaluate(() => window.checks.offlineWorklet());
  report("worklet in an OfflineAudioContext", offline, near(offline.centroid, 1000, 0.02) && offline.chromaB === 1 && offline.frames >= 93 && offline.groups[1] > 0.8 && offline.groups[0] < 0.3 && offline.groups[2] < 0.3 && near(offline.brightness, 0.566, 0.02));

  for (const [name, hash, mode] of [
    ["file through the worklet, after a click", "#file", "worklet"],
    ["worklet missing, main thread, after a click", "#missing", "main-thread"],
  ]) {
    p = await browser.newPage();
    p.on("pageerror", (e) => report("page error", String(e), false));
    await p.goto(`${base}/${hash}`);
    // Not waitForFunction: whatever the driver evaluates counts as a gesture too.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await p.click("button");
    const r = await p.evaluate(() => window.result);
    report(name, r, r.first === "needs-gesture" && r.mode === mode && near(r.bpm, 120, 0.01) && r.beats > 8 && r.bandHoldsTone > 12 && r.midOnsets > 12 && r.bandsAfterStop === null && r.end === "source-ended");
    const violations = await p.evaluate(() => window.checks.violations());
    report("policy violations", violations, violations.length === 0);
    await p.close();
  }

  p = await page();
  await p.click("button");
  const mic = await p.evaluate(() => window.checks.microphone());
  report("microphone, and its track after stop", mic, mic.status === "running" && mic.mode === "worklet" && mic.peak > 0.01 && mic.during[0] === "live" && mic.after[0] === "ended");
  p = await page();
  const race = await p.evaluate(() => window.checks.stopDuringPrompt());
  report("stop before the microphone answers", race, race.status === "stopped" && race.tracks[0] === "ended");
  const pending = p.evaluate(() => window.checks.sharing());
  await new Promise((r) => setTimeout(r, 7500));
  await p.click("button");
  const shared = await pending;
  report("sharing needs a click and ends with the capture; modulation runs", shared, shared.before === "off" && !shared.withoutClick && shared.withClick && shared.after === "off" && shared.size > 0.01);
  p = await page("/no-microphone");
  const blocked = await p.evaluate(() => window.checks.microphone());
  report("Permissions-Policy: microphone=()", blocked, blocked.status === "blocked-by-policy");
  p = await page();
  await p.click("button");
  const cors = await p.evaluate((u) => window.checks.stream(u), `http://127.0.0.1:${otherPort}/live.wav`);
  report("stream without CORS", cors, cors.status === "cors-blocked");
} finally {
  await browser.close();
  server.close();
  other.close();
}
process.exitCode = failed ? 1 : 0;
