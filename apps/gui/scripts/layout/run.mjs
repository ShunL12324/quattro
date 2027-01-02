// `pnpm layout`: the automated layout check. Builds the app, starts a throwaway daemon with seeded
// data (never the boss's), serves the production build and visits each scenario (scenarios.mjs) in
// dark and light at 960×600 and 1440×900, asserting shared edges, overflow, overlap, row heights,
// icon centring and corners (checks.js). Then it goes through every scene of `pnpm look` and measures what stands off
// its line (lines.js; alone: `--only lines`). Every finding gets a cropped screenshot in the report
// folder (layout-report/, report.md lists them). Exit code 1 when anything is found.
//
// Several pages work side by side, as many as the computer has room for; each takes the next scenario
// that nobody has visited. A change to one part needs only its scenarios: `--only rail,settings` visits
// those with one of these words in their name, `--in "dark 1440"` only those windows, `--list` names them all.
//
//   pnpm layout [--only <words,words>] [--in <window>] [--list] [--pages <n>] [--no-build] [--out <dir>] [--headed]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { findBinary, freePort, startDaemon } from "./daemon.mjs";
import { KNOWN } from "./lines-known.mjs";
import { install } from "./overlay.mjs";
import { SCENARIOS } from "./scenarios.mjs";
import { seed } from "./seed.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "../..");
const repo = path.resolve(app, "../..");

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const flag = (name) => process.argv.includes(name);
const out = path.resolve(arg("--out") ?? path.join(app, "layout-report"));
const only = arg("--only")
  ?.split(",")
  .map((w) => w.trim())
  .filter(Boolean);
const scenarios = SCENARIOS.filter((s) => !only || only.some((w) => s.name.includes(w)));
const LINES = "lines";
const withLines = !arg("--in") && (!only || only.includes(LINES));
if (flag("--list") || !(scenarios.length || withLines)) {
  console.log([...SCENARIOS.map((s) => s.name), LINES].join("\n"));
  process.exit(flag("--list") ? 0 : 2);
}
const tagOf = (cfg) => `${cfg.theme === "paper" ? "light" : "dark"} ${cfg.w}×${cfg.h}`;
const ALL_CONFIGS = [
  { theme: "dark", w: 1440, h: 900 },
  { theme: "paper", w: 1440, h: 900 },
  { theme: "dark", w: 960, h: 600 },
  { theme: "paper", w: 960, h: 600 },
];
const inFilter = arg("--in");
const CONFIGS = ALL_CONFIGS.filter((cfg) => tagOf(cfg).includes(inFilter ?? ""));
if (!CONFIGS.length) {
  console.error(
    `no windows match --in ${JSON.stringify(inFilter)}. Valid windows:\n${ALL_CONFIGS.map(tagOf).join("\n")}`,
  );
  process.exit(2);
}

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

/** Measures what stands off its line in every scene of `pnpm look`; each place is found once, with its scenes. */
async function measureLines(pages) {
  const from = Date.now();
  const dir = path.join(out, LINES);
  const args = [
    path.join(app, "scripts/look/shoot.mjs"),
    dir,
    "--lines",
    "--dist",
    path.join(app, "dist"),
    "--pages",
    String(pages),
  ];
  const child = spawn(process.execPath, args, { stdio: "inherit" });
  const code = await new Promise((done, fail) => {
    child.on("error", fail);
    child.on("exit", done);
  });
  const file = path.join(dir, "lines.json");
  const places = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8"))
    : [{ check: "scenario failed", detail: `the measuring ended with code ${code}`, scenes: [] }];
  const known = new Set();
  for (const { check, detail, where, scenes, shot } of places) {
    const entry = KNOWN.find((k) => where?.includes(k.place));
    if (entry) {
      known.add(entry);
      console.log(`known ${LINES}: ${detail} (${entry.why})`);
      continue;
    }
    const seenIn = `${scenes.slice(0, 2).join(", ")}${scenes.length > 2 ? ` and ${scenes.length - 2} more` : ""}`;
    findings.push({ config: seenIn, scenario: LINES, check, detail, shot: shot ? `${LINES}/${shot}` : null });
  }
  visits += 1;
  took.push([Date.now() - from, LINES]);
  for (const k of KNOWN)
    if (!known.has(k)) console.log(`repaired: take "${k.place}" out of lines-known.mjs (${k.why})`);
  const fresh = findings.filter((f) => f.scenario === LINES).length;
  console.log(`${fresh ? "FAIL" : "ok  "} ${LINES}: ${fresh} place(s) off their line (${secs(from)})`);
}

/** How many pages this computer has room for now: each takes about two threads and 700 MB. */
const room = () => Math.max(1, Math.min(8, Math.floor(os.cpus().length / 2), Math.floor(os.freemem() / 700e6)));

const started = Date.now();
const secs = (since = started) => ((Date.now() - since) / 1000).toFixed(1) + "s";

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
const took = [];
let shots = 0;
let visits = 0;
/** Writes report.md and findings.json of what has been visited so far. */
function report() {
  // in the order of the scenarios, whichever page was first
  const place = (f) => [
    SCENARIOS.findIndex((s) => s.name === f.scenario),
    CONFIGS.findIndex((c) => tagOf(c) === f.config),
  ];
  findings.sort((a, b) => place(a)[0] - place(b)[0] || place(a)[1] - place(b)[1]);

  // one entry per distinct problem, with the configs it shows up in
  const key = (f) => `${f.scenario}\n${f.check}\n${f.detail.replace(/-?\d+(\.\d+)?/g, "#")}`;
  const groups = new Map();
  for (const f of findings) {
    const g = groups.get(key(f)) ?? { ...f, configs: [] };
    g.configs.push(f.config);
    groups.set(key(f), g);
  }
  const lines = [
    `# Layout check: ${groups.size} problem(s), ${findings.length} finding(s) in ${took.length} of ${visits} visits (${secs()})`,
    "",
  ];
  for (const g of groups.values()) {
    lines.push(`- **${g.scenario} · ${g.check}**: ${g.detail}`, `  in ${g.configs.join(", ")}`);
    if (g.shot) lines.push(`  ![${g.check}](${g.shot})`);
  }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "report.md"), lines.join("\n") + "\n");
  fs.writeFileSync(path.join(out, "findings.json"), JSON.stringify(findings, null, 2));
  return { groups, lines };
}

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
  browser = await launchBrowser({ headless });
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  // the scenarios of a project with threads have a page of their own
  const passes = CONFIGS.flatMap((cfg) =>
    [false, true, "tasks"]
      .map((threads) => ({ cfg, threads, left: scenarios.filter((s) => (s.threads ?? false) === threads) }))
      .filter((p) => p.left.length),
  );
  /** Opens a page for one pass and visits its scenarios until none is left; others may take from it too. */
  const work = async ({ cfg, threads, left }) => {
    const tag = tagOf(cfg);
    const ctx = await browser.newContext({
      viewport: { width: cfg.w, height: cfg.h },
      deviceScaleFactor: 1,
      locale: "zh-CN",
    });
    await ctx.addInitScript((theme) => {
      localStorage.setItem("quattro.prefs", JSON.stringify({ locale: "system", theme, motion: "reduce" }));
    }, cfg.theme);
    const page = await ctx.newPage();
    // (what is not there by then will not come: a fault costs a few seconds, not thirty)
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) =>
      findings.push({ config: tag, scenario: "page", check: "script error", detail: e.message }),
    );
    const live = await install(page, seeded, { threads: !!threads, tasks: threads === "tasks" });
    const enter = async () => {
      await page.setViewportSize({ width: cfg.w, height: cfg.h });
      await page.goto(`${base}?daemon=${daemon.port}&token=${encodeURIComponent(daemon.token)}`, { timeout: 30000 });
      await page.locator(".rail .group-row").filter({ hasText: seeded.groupName }).first().click({ timeout: 30000 });
      await page.locator(".stream:visible > .vrow").first().waitFor({ timeout: 30000 });
      await page.waitForTimeout(800);
      await page.addScriptTag({ path: path.join(here, "checks.js") });
    };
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
    // in a small window the side panel lies over the conversation: open for its own scenarios, away for the chat's and the threads'
    const panelFor = async (name) => {
      if (cfg.w > 1040) return;
      const toggle = page.locator(".dock-toggle:visible");
      // (a thread without tasks has no panel)
      if (!(await toggle.count())) return;
      if ((await toggle.getAttribute("aria-expanded")) !== String(!/^(chat|threads):/.test(name))) {
        await toggle.click();
        await page.waitForTimeout(400);
      }
    };
    for (let s = left.shift(); s; s = left.shift()) {
      let found;
      const from = Date.now();
      try {
        // each begins on a fresh page: what it finds does not depend on what was visited before it
        await enter();
        await panelFor(s.name);
        found = await s.run({ page, snap, ...live });
      } catch (e) {
        const [what, ...log] = String(e.message).split("\n");
        const waited = log.find((l) => l.includes("waiting for"))?.trim() ?? "";
        const box = { x: 0, y: 0, width: cfg.w, height: cfg.h };
        found = [{ check: "scenario failed", detail: `${what} ${waited}`.trim(), box }];
      }
      took.push([Date.now() - from, `${s.name} (${tag})`]);
      const lines = found.map((f) => `\n    ${f.check}: ${f.detail}`);
      console.log(`${found.length ? "FAIL" : "ok  "} ${tag} · ${s.name} (${secs(from)})${lines.join("")}`);
      for (const f of found) {
        let shot = null;
        if (f.box) {
          shot = `${String(++shots).padStart(3, "0")}.png`;
          const png = f.png ?? (await page.screenshot({ clip: clipOf(f.box) }).catch(() => null));
          if (png) fs.writeFileSync(path.join(out, shot), png);
          else shot = null;
        }
        delete f.png;
        findings.push({ config: tag, scenario: s.name, ...f, shot });
      }
      // (written again after each: a run that is stopped has not run for nothing)
      report();
    }
    await ctx.close();
  };
  visits = passes.reduce((n, p) => n + p.left.length, 0);
  const pages = Math.min(visits, Number(arg("--pages")) || room());
  console.log(`${visits} visits on ${pages} page(s) side by side`);
  // (beside the visits, on what they leave of the computer: its scenes have a clock of their own, so load does not change them)
  const measured = withLines && measureLines(Math.max(2, Math.min(12, Math.floor(os.cpus().length / 2) - pages)));
  await Promise.all(
    Array.from({ length: pages }, async () => {
      for (;;) {
        const pass = passes.reduce((a, b) => (b.left.length > a.left.length ? b : a));
        if (!pass.left.length) return;
        await work(pass);
      }
    }),
  );
  await measured;
} finally {
  await browser?.close();
  await server?.close();
  daemon.stop();
}

const { groups, lines } = report();
console.log(lines.join("\n").replace(/\n {2}!\[.*\]\(.*\)/g, ""));
took.sort((a, b) => b[0] - a[0]);
console.log(
  `\nlongest: ${took
    .slice(0, 5)
    .map(([ms, what]) => `${what} ${(ms / 1000).toFixed(1)}s`)
    .join(", ")}`,
);
console.log(`report: ${path.join(out, "report.md")}`);
process.exit(groups.size ? 1 : 0);
