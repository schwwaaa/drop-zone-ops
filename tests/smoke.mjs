// Drop Zone Ops smoke test: opens the builder (public_website/app.html) in
// headless Chrome and runs the documented workflow with the repo's own
// templates. It checks durations survive every step:
//   import playlist-template.csv and .json → runtime and counts are right →
//   export M3U → each #EXTINF has the right seconds and tag, unknown = -1 →
//   load that M3U into the break injector → durations and tags kept.
// Fails on any JavaScript error.
//
// Run:  npm install, then npm test   (uses the Chrome installed on the machine;
//       set CHROME_PATH to use another Chrome or Chromium)
import { chromium } from "playwright-core";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";

const site = fileURLToPath(new URL("../public_website/", import.meta.url));
const csv = join(site, "playlist-template.csv");
const json = join(site, "playlist-template.json");

// What the templates say, read independently of the app: [name, seconds, tag].
const toSec = (s) => String(s).split(":").map(Number).reduce((a, n) => a * 60 + n, 0);
const expected = readFileSync(csv, "utf8").trim().split("\n").slice(1).map((l) => {
  const [, name, dur, tag] = l.split(",");
  return { name, sec: toSec(dur), tag };
});
const total = expected.reduce((s, e) => s + e.sec, 0);
const hms = (t) => [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map((n) => String(n).padStart(2, "0")).join(":");

let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "✔" : "✖"} ${what}`); if (!ok) failures++; };

const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" },
);
const page = await browser.newPage({ acceptDownloads: true });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|ERR_/i.test(m.text())) errors.push(m.text()); });
page.on("dialog", (d) => d.accept()); // "local items have no base path — export anyway?"

const open = async () => { await page.goto(pathToFileURL(join(site, "app.html")).href); };
const stat = (id) => page.textContent(`#stat-${id}`).then((t) => t.trim());

// 1. CSV template.
await open();
await page.setInputFiles("#import-input", csv);
await page.waitForTimeout(300);
check(await stat("total") === String(expected.length), `CSV import: ${expected.length} items`);
// The runtime shows H:MM:SS, or MM:SS under an hour.
const sameTime = (shown) => shown === hms(total) || `00:${shown}` === hms(total);
const runtime = await stat("runtime");
check(sameTime(runtime), `CSV import keeps durations: runtime ${runtime} (template adds up to ${hms(total)})`);

// 2. JSON template, on a fresh page.
await open();
await page.setInputFiles("#import-input", json);
await page.waitForTimeout(300);
const runtimeJson = await stat("runtime");
check(sameTime(runtimeJson), `JSON import keeps durations: runtime ${runtimeJson}`);

// 3. Add a remote URL with no known duration, then export.
await page.fill("#url-input", "https://example.com/stream.mp4");
await page.fill("#url-name-input", "Remote stream");
await page.press("#url-input", "Enter");
await page.waitForTimeout(200);
const [download] = await Promise.all([page.waitForEvent("download"), page.$eval('button[onclick="exportM3U()"]', (b) => b.click())]);
const m3uPath = join(mkdtempSync(join(tmpdir(), "dzo-")), "export.m3u");
await download.saveAs(m3uPath);
const lines = readFileSync(m3uPath, "utf8").split("\n").filter((l) => l.startsWith("#EXTINF"));
const ok = expected.every((e, i) => lines[i] === `#EXTINF:${e.sec} tvg-type="${e.tag}",${e.name}`);
check(ok, `M3U export: each #EXTINF has the template's seconds and tag (first: ${lines[0]})`);
check(lines.at(-1)?.startsWith("#EXTINF:-1 "), `M3U export: unknown duration written as -1 (${lines.at(-1)})`);

// 4. Load the exported M3U into the break injector's content source.
await open();
await page.setInputFiles("#inj-m3u-input", m3uPath);
await page.waitForTimeout(300);
const injected = await page.evaluate(() => injContentSource.map((i) => [i.name, i.duration, i.tag]));
const keeps = expected.every((e, i) => injected[i]?.[1] === e.sec && injected[i]?.[2] === e.tag);
check(injected.length === expected.length + 1 && keeps, `break injector reads the exported M3U with durations and tags (${injected.length} items)`);

check(errors.length === 0, `no JavaScript errors${errors.length ? ": " + errors.join(" | ") : ""}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed.` : "\nAll Drop Zone Ops checks passed.");
process.exit(failures ? 1 : 0);
