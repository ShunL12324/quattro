// `pnpm --filter @quattro/app layout`: automated layout, keyboard & 600-comment perf check for
// Quattro Next Step 2 (Home & Post on fake core, 600 comments in a single tree and in 6 pieces).
//
//   node scripts/layout/run.mjs [--only <words>] [--no-build] [--out <dir>] [--headed]
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { serve } from "../../../contract/fake.mjs";
import { SCENARIOS } from "./scenarios.mjs";

const { WebSocketServer } = createRequire(new URL("../../../contract/fake.mjs", import.meta.url))("ws");

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "../..");
const repo = path.resolve(app, "..");

let chromium, build, preview;
try {
  ({ chromium } = await import("playwright-core"));
  ({ build, preview } = await import("vite"));
} catch (e) {
  if (e.code !== "ERR_MODULE_NOT_FOUND") throw e;
  console.error(`layout check: ${e.message.split("\n")[0]}\nRun \`pnpm install\` at repo root first.`);
  process.exit(2);
}

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const flag = (name) => process.argv.includes(name);
const out = path.resolve(arg("--out") ?? path.join(os.tmpdir(), "quattro-next-layout-report"));
const only = arg("--only");

const CONFIGS = [
  { w: 1440, h: 900, theme: "light" },
  { w: 960, h: 600, theme: "dark" },
];

const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer();
    s.once("error", no).listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });

/** Starts a 600-comment fake core (`mode`: "single" = 60 roots × 10; "pieces" = 6 pieces × 100, 1 open). */
async function startBigCore(mode) {
  const fixture = JSON.parse(fs.readFileSync(path.join(repo, "contract/fixtures/post.json"), "utf8"));
  const comments = [];
  const works = [];
  let id = 1;
  if (mode === "pieces") {
    for (let w = 0; w < 6; w++) {
      const rootId = id++;
      comments.push({
        id: rootId,
        rev: 100 + rootId,
        key: `bigw-${rootId}`,
        post: 1,
        parent: null,
        author: 7,
        body: `第 ${w + 1} 件事说明：请 @stella 和 @rex 核对边界情况并确认 \`pnpm check\` 通过。`,
        created_at: 1798000000000 + rootId * 1000,
      });
      works.push({
        id: rootId,
        rev: 900 + w,
        post: 1,
        title: `第 ${w + 1} 件事`,
        owner: 1 + (w % 4),
        helpers: [],
        after: [],
        state: w === 0 ? "doing" : "done",
        result: w === 0 ? null : `第 ${w + 1} 件事已完成`,
        done_at: null,
        dropped: false,
        last: null,
        branch: null,
      });
      let parent = rootId;
      for (let k = 1; k < 100; k++) {
        const cid = id++;
        comments.push({
          id: cid,
          rev: 100 + cid,
          key: `bigw-${cid}`,
          post: 1,
          parent,
          author: k % 2 === 0 ? 4 : 5,
          body: `第 ${w + 1} 件事第 ${k} 条回复：说明细节并引用 \`app/src/pages/Post.tsx\`。`,
          created_at: 1798000000000 + cid * 1000,
        });
        parent = k % 5 === 0 ? rootId : cid;
      }
    }
  } else {
    for (let r = 0; r < 60; r++) {
      const rootId = id++;
      comments.push({
        id: rootId,
        rev: 100 + rootId,
        key: `big-${rootId}`,
        post: 1,
        parent: null,
        author: 7,
        body: `第 ${r + 1} 组讨论：请 @stella 和 @rex 核对这一枝的边界情况，并确认 \`pnpm check\` 通过。`,
        created_at: 1798000000000 + rootId * 1000,
      });
      let parent = rootId;
      for (let d = 0; d < 9; d++) {
        const cid = id++;
        comments.push({
          id: cid,
          rev: 100 + cid,
          key: `big-${cid}`,
          post: 1,
          parent,
          author: d % 2 === 0 ? 4 : d % 3 === 0 ? 5 : null,
          body: `第 ${r + 1} 组第 ${d + 1} 层回复：说明细节并引用 \`app/src/pages/Post.tsx\`。`,
          created_at: 1798000000000 + cid * 1000,
        });
        parent = cid;
      }
    }
  }
  fixture.rows.comment = comments;
  fixture.rows.work = works;
  fixture.rows.question = [];
  fixture.rows.post[0].work = works.map((w) => w.state);
  fixture.rows.post[0].state = "doing";
  fixture.rev = 1000;
  const dbName = `big600-${mode}`;
  const token = dbName;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "access-control-allow-origin": "*", "content-type": "application/json" }).end("{}");
  });
  const wss = new WebSocketServer({ server, path: "/live" });
  wss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const watch = JSON.parse(String(raw));
      const reset = watch.db !== dbName;
      const rows = {
        project: reset || watch.since < 1000 ? fixture.rows.project : [],
        member: reset || watch.since < 1000 ? fixture.rows.member : [],
        post: reset || watch.since < 1000 ? fixture.rows.post : [],
        comment: watch.post === 1 && (reset || watch.post_since < 1000) ? fixture.rows.comment : [],
        work: watch.post === 1 && (reset || watch.post_since < 1000) ? fixture.rows.work : [],
        question: [],
        session: watch.post === 1 && (reset || watch.post_since < 1000) ? fixture.rows.session : [],
        question: [],
      };
      ws.send(JSON.stringify({ sync: { db: dbName, rev: 1000, reset, post: watch.post, rows } }));
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    token,
    close: () => {
      wss.clients.forEach((s) => s.terminate());
      server.closeAllConnections?.();
      return new Promise((ok) => server.close(ok));
    },
  };
}

async function runBench({ browser, base, mode, jumpId, label }) {
  const big = await startBigCore(mode);
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  try {
    const cdp = await ctx.newCDPSession(page);
    const freshHome = async () => {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      await page.goto(`${base}1?url=${encodeURIComponent(big.url)}&token=${encodeURIComponent(big.token)}`);
      await page.locator('section[data-tone="doing"] button[data-tone="doing"]').first().waitFor({ timeout: 5000 });
      await page.locator('section[data-tone="done"] button[data-tone="done"]').first().click();
      await page.locator("[data-post]").waitFor({ timeout: 5000 });
      await page.locator("header[data-tauri-drag-region] button").first().click();
      await page.locator("[data-home]").waitFor({ timeout: 5000 });
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    };

    const measureOpen = () =>
      page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const btn = [...document.querySelectorAll('section[data-tone="doing"] button[data-tone="doing"]')].find(
              (b) => b.textContent?.includes("微信也能看到远程电脑"),
            );
            if (!btn) {
              reject(new Error("post #112 button not found"));
              return;
            }
            const timer = setTimeout(() => reject(new Error("timed out waiting for 600-comment post")), 10000);
            const t0 = performance.now();
            const obs = new MutationObserver(() => {
              if (document.querySelector("[data-post] article[id^='c']")) {
                obs.disconnect();
                clearTimeout(timer);
                requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.round(performance.now() - t0))));
              }
            });
            obs.observe(document.body, { childList: true, subtree: true });
            btn.click();
          }),
      );

    // Best of three: background load on the machine only adds time.
    const opens = [];
    for (let i = 0; i < 3; i++) {
      await freshHome();
      opens.push(await measureOpen());
    }
    const openMs = Math.min(...opens);
    const renderedCount = await page.locator("[data-post] article[id^='c']").count();
    await page.locator("header[data-tauri-drag-region] button").first().click();
    await page.locator("[data-home]").waitFor({ timeout: 5000 });
    const reopenMs = await measureOpen();

    // Verify jumping to an old folded comment unfolds it.
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await page.goto(
      `${base}1/112?url=${encodeURIComponent(big.url)}&token=${encodeURIComponent(big.token)}#c${jumpId}`,
    );
    await page.locator(`#c${jumpId}`).waitFor({ timeout: 5000 });
    const jumpVisible = await page.locator(`#c${jumpId}`).isVisible();

    console.log(
      `${label} @ 4x slower CPU: first-open ${opens.join(" / ")} ms (best ${openMs} ms), reopen ${reopenMs} ms (${renderedCount} comments mounted initially, #c${jumpId} jump ok: ${jumpVisible})`,
    );
    return { label, openMs, reopenMs, renderedCount, jumpId, jumpVisible };
  } finally {
    await ctx.close();
    await big.close();
  }
}

const started = Date.now();
const secs = () => ((Date.now() - started) / 1000).toFixed(1) + "s";

if (!flag("--no-build")) {
  await build({ root: app, logLevel: "warn" });
  console.log(`built (${secs()})`);
}

let server;
let browser;
const findings = [];
const benchResults = [];

try {
  server = await preview({
    root: app,
    logLevel: "warn",
    preview: { port: await freePort(), host: "127.0.0.1", strictPort: true },
  });
  const base = server.resolvedUrls.local[0];
  browser = await chromium
    .launch({ channel: process.env.LAYOUT_BROWSER ?? "chrome", headless: !flag("--headed") })
    .catch(() => chromium.launch({ channel: "msedge", headless: !flag("--headed") }));
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const scenarios = SCENARIOS.filter((s) => !only || s.name.includes(only));

  for (const cfg of CONFIGS) {
    const tag = `${cfg.w}×${cfg.h}`;
    const fake = await serve({ fixture: "post", pace: 40 });
    const ctx = await browser.newContext({
      viewport: { width: cfg.w, height: cfg.h },
      colorScheme: cfg.theme,
      deviceScaleFactor: 1,
      locale: "zh-CN",
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) =>
      findings.push({ config: tag, scenario: "page", check: "script error", detail: e.message }),
    );
    try {
      await page.goto(`${base}1?url=${encodeURIComponent(fake.url)}&token=${encodeURIComponent(fake.token)}`);
      await page.locator("[data-home]").waitFor({ timeout: 5000 });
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
      const snap = async (list) => {
        for (const f of list)
          if (f.box && !f.png) f.png = await page.screenshot({ clip: clipOf(f.box) }).catch(() => null);
        return list;
      };

      for (const s of scenarios) {
        let found;
        try {
          found = await s.run({ page, snap, base, fake });
        } catch (e) {
          found = [{ check: "scenario failed", detail: String(e.message).split("\n")[0] }];
        }
        for (const f of found) {
          const n = findings.length + 1;
          let shot = null;
          if (f.png || f.box) {
            shot = `${String(n).padStart(3, "0")}.png`;
            const buf = f.png ?? (await page.screenshot({ clip: clipOf(f.box) }).catch(() => null));
            if (buf) fs.writeFileSync(path.join(out, shot), buf);
            else shot = null;
          }
          findings.push({ config: tag, scenario: s.name, check: f.check, detail: f.detail, shot });
        }
      }
    } finally {
      await ctx.close();
      await fake.close();
    }
  }

  // 600-comment benchmarks on 4x slower CPU (1440×900): both single tree and 6 pieces (1 open)
  if (!only || "600".includes(only) || "perf".includes(only)) {
    for (const spec of [
      { mode: "single", jumpId: 5, label: "600-comment single tree" },
      { mode: "pieces", jumpId: 550, label: "600-comment 6 pieces (1 open)" },
    ]) {
      const r = await runBench({ browser, base, ...spec });
      benchResults.push(r);
      if (Math.max(r.openMs, r.reopenMs) > 300) {
        findings.push({
          config: "1440×900 (4x CPU)",
          scenario: `perf: ${r.label}`,
          check: "open time",
          detail: `${r.label} took ${r.openMs} ms to open, ${r.reopenMs} ms to reopen (limit 300 ms)`,
        });
      }
      if (!r.jumpVisible) {
        findings.push({
          config: "1440×900 (4x CPU)",
          scenario: `perf: ${r.label}`,
          check: "folded jump",
          detail: `#c${r.jumpId} did not unfold on address jump`,
        });
      }
    }
  }
} finally {
  await browser?.close();
  await server?.close();
}

const lines = [`# Next layout check: ${findings.length} finding(s) (${secs()})`, ""];
for (const b of benchResults) {
  lines.push(
    `- **${b.label} @ 4x CPU**: cold **${b.openMs} ms**, reopen **${b.reopenMs} ms** (${b.renderedCount} mounted initially, #c${b.jumpId} unfold=${b.jumpVisible})`,
  );
}
if (benchResults.length) lines.push("");
for (const f of findings) {
  lines.push(`- **${f.config} · ${f.scenario} · ${f.check}**: ${f.detail}`);
  if (f.shot) lines.push(`  ![${f.check}](${f.shot})`);
}
fs.writeFileSync(path.join(out, "report.md"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
console.log(`report: ${path.join(out, "report.md")}`);
process.exit(findings.length ? 1 : 0);
