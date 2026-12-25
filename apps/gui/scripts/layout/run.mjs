// `pnpm layout`: the automated layout check. Builds the app, starts a throwaway daemon with seeded
// data (never the boss's), serves the production build and visits each scenario (scenarios.mjs) in
// dark and light at 960×600 and 1440×900, asserting shared edges, overflow, overlap, row heights,
// icon centring and corners (checks.js). Every finding gets a cropped screenshot in the report
// folder (layout-report/, report.md lists them). Exit code 1 when anything is found.
//
//   pnpm layout [--only <scenario words>] [--no-build] [--out <dir>] [--headed]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { findBinary, freePort, startDaemon } from "./daemon.mjs";
import { install } from "./overlay.mjs";
import { SCENARIOS } from "./scenarios.mjs";
import { seed } from "./seed.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "../..");
const repo = path.resolve(app, "../..");

// the dev dependencies this needs; a checkout that has not installed them gets told how
let launchBrowser, build, preview;
try {
  ({ launchBrowser } = await import("../browser.mjs"));
  ({ build, preview } = await import("vite"));
} catch (e) {
  if (e.code !== "ERR_MODULE_NOT_FOUND") throw e;
  console.error(`pnpm layout: ${e.message.split("\n")[0]}\nRun \`pnpm install\` in ${app} first.`);
  process.exit(2);
}
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const flag = (name) => process.argv.includes(name);
const out = path.resolve(arg("--out") ?? path.join(app, "layout-report"));
const only = arg("--only");
const CONFIGS = [
  { theme: "dark", w: 1440, h: 900 },
  { theme: "paper", w: 1440, h: 900 },
  { theme: "dark", w: 960, h: 600 },
  { theme: "paper", w: 960, h: 600 },
];

const started = Date.now();
const secs = () => ((Date.now() - started) / 1000).toFixed(1) + "s";

if (!flag("--no-build")) {
  await build({ root: app, logLevel: "warn" });
  console.log(`built (${secs()})`);
}
const appVersion = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8")).version;
const picked = findBinary(repo, appVersion);
console.log(`daemon binary: ${picked.bin} (${picked.version}; ${picked.note})`);
const daemon = await startDaemon(picked.bin);
let server;
let browser;
const findings = [];
try {
  const seeded = seed(daemon);
  console.log(`daemon on :${daemon.port}, seeded (${secs()})`);
  server = await preview({
    root: app,
    logLevel: "warn",
    preview: { port: await freePort(), host: "127.0.0.1", strictPort: true },
  });
  const base = server.resolvedUrls.local[0];
  const headless = !flag("--headed");
  browser = await launchBrowser({ channel: process.env.LAYOUT_BROWSER ?? "chrome", headless }).catch(() =>
    launchBrowser({ channel: "msedge", headless }),
  );
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const scenarios = SCENARIOS.filter((s) => !only || s.name.includes(only));

  // the scenarios of a project with threads have a page of their own
  const passes = CONFIGS.flatMap((cfg) =>
    [false, true, "tasks"]
      .map((threads) => ({ cfg, threads, visits: scenarios.filter((s) => (s.threads ?? false) === threads) }))
      .filter((p) => p.visits.length),
  );
  for (const { cfg, threads, visits } of passes) {
    const tag = `${cfg.theme === "paper" ? "light" : "dark"} ${cfg.w}×${cfg.h}`;
    const ctx = await browser.newContext({
      viewport: { width: cfg.w, height: cfg.h },
      deviceScaleFactor: 1,
      locale: "zh-CN",
    });
    await ctx.addInitScript((theme) => {
      localStorage.setItem("quattro.prefs", JSON.stringify({ locale: "system", theme, motion: "reduce" }));
    }, cfg.theme);
    const page = await ctx.newPage();
    page.on("pageerror", (e) =>
      findings.push({ config: tag, scenario: "page", check: "script error", detail: e.message }),
    );
    const live = await install(page, seeded, { threads: !!threads, tasks: threads === "tasks" });
    await page.goto(`${base}?daemon=${daemon.port}&token=${encodeURIComponent(daemon.token)}`);
    await page.locator(".rail .group-row").filter({ hasText: seeded.groupName }).first().click();
    await page.locator(".stream:visible > .vrow").first().waitFor();
    await page.waitForTimeout(800);
    await page.addScriptTag({ path: path.join(here, "checks.js") });
    const clipOf = (box) => {
      const x = Math.max(0, Math.floor(box.x));
      const y = Math.max(0, Math.floor(box.y));
      return {
        x,
        y,
        width: Math.max(8, Math.min(cfg.w - x, Math.ceil(box.width))),
        height: Math.max(8, Math.min(cfg.h - y, Math.ceil(box.height))),
      };
    };
    /** Captures each finding's crop now, for scenarios that move on before they return. */
    const snap = async (list) => {
      for (const f of list)
        if (f.box && !f.png) f.png = await page.screenshot({ clip: clipOf(f.box) }).catch(() => null);
      return list;
    };
    // in a small window the side panel lies over the conversation: open for its own scenarios, away for the chat's
    const panelFor = async (name) => {
      if (cfg.w > 1180 || name.startsWith("threads:")) return;
      const toggle = page.locator(".dock-toggle:visible");
      if ((await toggle.getAttribute("aria-expanded")) !== String(!name.startsWith("chat:"))) {
        await toggle.click();
        await page.waitForTimeout(400);
      }
    };
    for (const s of visits) {
      let found;
      try {
        await panelFor(s.name);
        found = await s.run({ page, snap, ...live });
      } catch (e) {
        found = [{ check: "scenario failed", detail: String(e.message).split("\n")[0] }];
      }
      for (const f of found) {
        const n = findings.length + 1;
        let shot = null;
        if (f.box) {
          shot = `${String(n).padStart(3, "0")}.png`;
          const png = f.png ?? (await page.screenshot({ clip: clipOf(f.box) }).catch(() => null));
          if (png) fs.writeFileSync(path.join(out, shot), png);
          else shot = null;
        }
        delete f.png;
        findings.push({ config: tag, scenario: s.name, ...f, shot });
      }
    }
    await ctx.close();
  }
} finally {
  await browser?.close();
  await server?.close();
  daemon.stop();
}

// one entry per distinct problem, with the configs it shows up in
const key = (f) => `${f.scenario}\n${f.check}\n${f.detail.replace(/-?\d+(\.\d+)?/g, "#")}`;
const groups = new Map();
for (const f of findings) {
  const g = groups.get(key(f)) ?? { ...f, configs: [] };
  g.configs.push(f.config);
  groups.set(key(f), g);
}
const lines = [`# Layout check: ${groups.size} problem(s), ${findings.length} finding(s) (${secs()})`, ""];
for (const g of groups.values()) {
  lines.push(`- **${g.scenario} · ${g.check}**: ${g.detail}`, `  in ${g.configs.join(", ")}`);
  if (g.shot) lines.push(`  ![${g.check}](${g.shot})`);
}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "report.md"), lines.join("\n") + "\n");
fs.writeFileSync(path.join(out, "findings.json"), JSON.stringify(findings, null, 2));
console.log(lines.join("\n").replace(/\n {2}!\[.*\]\(.*\)/g, ""));
console.log(`\nreport: ${path.join(out, "report.md")}`);
process.exit(groups.size ? 1 : 0);
