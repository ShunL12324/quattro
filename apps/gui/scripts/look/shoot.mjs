// Pictures and a film of the app as a checkout has it, on made-up data (standin.js), always the same way, so that
// two looks can be put side by side (compare.mjs). No daemon runs and nothing leaves the page.
//
//   pnpm look OUT [--app <apps/gui of another checkout>] [--only pictures|film] [--scene <words>] [--theme paper]
//             [--locale zh-CN] [--members 40] [--threads few|many] [--main 6] [--size 2560x1440] [--dock 252] [--reduced]
//
// `--members 3` or `--members 40` gives it a smaller or larger team, `--quiet` one mostly at rest with much finished work.
// `--scene` takes only the screens and moments with these words in their name (several with commas); `--theme paper` films in light,
// `--reduced` films with the app's reduced motion.
// `--dock 252` makes the side panel that wide.
// `--main 6` leaves only the Main thread, with six members at work.
// `--lines` takes no pictures: it measures in every scene what stands off its line (../layout/lines.js) and writes
// lines.json with a crop of each place, and sizes.json. `pnpm layout` does this too; `--dist DIR` takes an app built before.
// The film needs ffmpeg.
//
// The film is made picture by picture: the page's clock and its animations go on by a 60th of a second, then a
// screenshot is taken. So it shows how a movement is meant, not whether this computer keeps up with it. Not in step
// with that clock: the browser's own smooth scrolling (switched off here) and videos.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build, preview } from "vite";

import { launchBrowser } from "../browser.mjs";
import { freePort } from "../layout/daemon.mjs";
import { MOMENTS, SCREENS } from "./scenes.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const only = arg("--only");
const scene = arg("--scene");
const LOCALE = arg("--locale") ?? "en";
if (!process.argv[2] || process.argv[2].startsWith("--")) {
  console.error(
    "pnpm look OUT [--app DIR] [--only pictures|film] [--scene <words>] [--theme paper] [--locale zh-CN] [--members 40] [--quiet] [--threads few|many] [--main 6] [--size 2560x1440] [--dock 252] [--reduced] [--lines [--pages N] [--dist DIR]]",
  );
  process.exit(2);
}
const out = path.resolve(process.argv[2]);
const app = path.resolve(arg("--app") ?? path.join(here, "../.."));
// (measuring needs only where a movement ends, so its clock takes longer steps)
const FPS = process.argv.includes("--lines") ? 10 : 60;
const SIZES = arg("--size")
  ? [arg("--size").split("x").map(Number)]
  : [
      [1440, 900],
      [1100, 700],
    ];
// `--lines`: no pictures but measuring, on every scene at once (lines.js): what is off its line, and by how much.
const LINES = process.argv.includes("--lines");
const picked = (list) => list.filter((s) => !scene || scene.split(",").some((words) => s.name.includes(words)));

const started = Date.now();
const log = (text) => console.log(`${((Date.now() - started) / 1000).toFixed(0)}s ${text}`);
const failures = [];
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-look-"));
process.on("exit", () => fs.rmSync(temp, { recursive: true, force: true }));

/** One window of the app, with a clock that only `run` moves. */
async function open(browser, url, { theme, size: [width, height], scale, label, locale = LOCALE }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, locale: "en-US" });
  await context.clock.install({ time: new Date("2026-01-15T10:00:00") });
  await context.addInitScript(
    (prefs) => {
      localStorage.setItem("quattro.prefs", JSON.stringify(prefs));
    },
    { locale, theme, motion: process.argv.includes("--reduced") ? "reduce" : "full" },
  );
  const members = Number(arg("--members"));
  if (arg("--dock")) await context.addInitScript((w) => localStorage.setItem("quattro.dockWidth", w), arg("--dock"));
  if (members) await context.addInitScript((n) => (window.lookMembers = n), members);
  if (arg("--threads")) await context.addInitScript((n) => (window.lookThreads = n), arg("--threads"));
  if (arg("--main")) await context.addInitScript((n) => (window.lookMain = n), Number(arg("--main")));
  if (process.argv.includes("--quiet")) await context.addInitScript(() => (window.lookQuiet = true));
  await context.addInitScript({ path: path.join(here, "standin.js") });
  await context.addInitScript(holdAnimations);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => {
    const msg = `ERROR in the page${label ? ` (${label})` : ""}: ${e.message}`;
    log(msg);
    failures.push(msg);
  });
  await page.route(
    (u) => u.port !== new URL(url).port,
    (route) =>
      route.request().url().includes("checkout.svg")
        ? route.fulfill({ path: path.join(here, "checkout.svg"), contentType: "image/svg+xml" })
        : route.request().method() === "POST" && route.request().url().includes("/attachments")
          ? route.fulfill({ json: { path: "/kept/file", size: 1 }, headers: { "access-control-allow-origin": "*" } })
          : route.request().method() === "OPTIONS"
            ? route.fulfill({
                status: 204,
                headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
              })
            : route.abort(),
  );
  // (port 1: no daemon, should a request ever get past the stand-in)
  await page.goto(`${url}?daemon=1&token=none`);
  await context.clock.pauseAt(new Date("2026-01-15T10:01:00"));

  const pointer = { x: width * 0.55, y: height * 0.5 };
  let left = 0;
  const window = {
    page,
    pointer,
    /** Called after each 60th of a second. */
    onFrame: null,
    async run(seconds) {
      for (let n = Math.round(seconds * FPS); n > 0; n--) await window.frame();
    },
    async frame() {
      left += 1000 / FPS;
      const ms = Math.floor(left);
      left -= ms;
      await context.clock.runFor(ms);
      await page.evaluate(moveAnimations, 1000 / FPS);
      await window.onFrame?.();
    },
    /** The pointer goes to something, as a hand would. */
    async point(target, seconds = 0.45) {
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      const [from, to] = [{ ...pointer }, { x: box.x + Math.min(box.width / 2, 90), y: box.y + box.height / 2 }];
      for (let i = 1, n = Math.round(seconds * FPS); i <= n; i++) {
        const part = 0.5 - 0.5 * Math.cos((Math.PI * i) / n);
        pointer.x = from.x + (to.x - from.x) * part;
        pointer.y = from.y + (to.y - from.y) * part;
        await page.mouse.move(pointer.x, pointer.y);
        await window.frame();
      }
    },
    async click(target, options) {
      await window.point(target);
      await page.mouse.down(options);
      await window.run(0.07);
      await page.mouse.up(options);
    },
  };
  await page.mouse.move(pointer.x, pointer.y);
  await window.run(1);
  await page.locator(".rail .group-row", { hasText: "Shop" }).click();
  await window.run(0.3);
  if (!arg("--main")) await page.locator(".thread-pane .thread-row", { hasText: "Checkout on one page" }).click();
  await window.run(0.5);
  return window;
}

/** In the page: an animation is held as it starts. On a busy computer a short one would be over before the next frame. */
function holdAnimations() {
  const held = (window.heldAnimations ??= new WeakSet());
  const hold = () => {
    for (const a of document.getAnimations()) {
      if (held.has(a) || a.playState !== "running") continue;
      held.add(a);
      a.pause();
      a.currentTime = 0;
    }
  };
  for (const event of ["transitionrun", "animationstart"]) document.addEventListener(event, hold, true);
}

/** In the page: every animation goes on by `ms`; one that has reached its end is ended, so what waits for it goes on. */
function moveAnimations(ms) {
  const held = (window.heldAnimations ??= new WeakSet());
  for (const a of document.getAnimations()) {
    if (!held.has(a)) {
      if (a.playState === "paused") continue; // the app's own doing
      held.add(a);
      a.pause();
      a.currentTime = 0;
      continue;
    }
    if (a.playState !== "paused") a.pause();
    const end = a.effect.getComputedTiming().endTime;
    const next = (a.currentTime ?? 0) + ms * a.playbackRate;
    if (a.playbackRate < 0 ? next <= 0 : next >= end) a.finish();
    else a.currentTime = next;
  }
}

/** In the page: where the ink of each text, icon and face begins and ends (not its box), to check alignment. */
function inkBoxes() {
  const boxes = [];
  const add = (kind, text, r) => {
    if (r.width > 0.5 && r.height > 0.5) boxes.push({ kind, text, l: r.left, r: r.right, t: r.top, b: r.bottom });
  };
  const seen = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.data.trim() || !seen(n.parentElement)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const clip = n.parentElement.closest(".clip")?.getBoundingClientRect();
    for (const r of range.getClientRects())
      add(
        "text",
        n.data.trim().slice(0, 40),
        new DOMRect(r.left, r.top, Math.min(r.right, clip?.right ?? r.right) - r.left, r.height),
      );
  }
  for (const svg of document.querySelectorAll("svg")) {
    if (!seen(svg) || svg.closest(".av")) continue;
    const parts = [...svg.querySelectorAll("path,circle,rect,line,polyline,ellipse")].map((e) => {
      const r = e.getBoundingClientRect();
      const st = getComputedStyle(e);
      const s =
        st.stroke === "none"
          ? 0
          : (parseFloat(st.strokeWidth) * svg.getBoundingClientRect().width) / (svg.viewBox.baseVal.width || 24) / 2;
      return { l: r.left - s, r: r.right + s, t: r.top - s, b: r.bottom + s };
    });
    if (!parts.length) continue;
    const l = Math.min(...parts.map((p) => p.l)),
      t = Math.min(...parts.map((p) => p.t));
    add(
      "icon",
      svg.closest("button,a,div")?.className?.toString().slice(0, 40) ?? "",
      new DOMRect(l, t, Math.max(...parts.map((p) => p.r)) - l, Math.max(...parts.map((p) => p.b)) - t),
    );
  }
  for (const av of document.querySelectorAll(".av")) if (seen(av)) add("face", "", av.getBoundingClientRect());
  return boxes;
}

/** In the page: size, type and look of every control and text style, to count how many kinds there are. */
function controls() {
  const seen = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const box = (r) => ({ l: r.left, r: innerWidth - r.right, t: r.top, w: r.width, h: r.height });
  const place = (el) => {
    const c = el.parentElement?.closest(
      "[role=dialog],[role=menu],.thread-pane,.rail,.composer,.tasks-head,.members-head,.reader,.panel,.head,main",
    );
    return c ? c.className.toString().split(" ")[0] || c.role : "";
  };
  const buttons = [...document.querySelectorAll("button,a[href],[role=button],input,textarea,select")]
    .filter((e) => seen(e) && e.getBoundingClientRect().width > 1)
    .map((e) => {
      const st = getComputedStyle(e);
      const svg = e.querySelector("svg:not(.av svg)")?.getBoundingClientRect();
      return {
        cls: e.className.toString(),
        in: place(e),
        row: e.parentElement?.className?.toString().slice(0, 50),
        text: (e.innerText || e.ariaLabel || e.placeholder || "").trim().replace(/\s+/g, " ").slice(0, 30),
        ...box(e.getBoundingClientRect()),
        font: `${st.fontSize}/${st.fontWeight}`,
        color: st.color,
        plate: st.backgroundColor,
        round: st.borderRadius,
        icon: svg ? Math.round(svg.width * 10) / 10 : 0,
      };
    });
  const texts = {};
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const e = n.parentElement;
    if (!n.data.trim() || !seen(e)) continue;
    const st = getComputedStyle(e);
    const key = `${st.fontSize}/${st.fontWeight} ${st.color}`;
    (texts[key] ??= []).push(`${place(e)}|${e.className.toString().slice(0, 24)}|${n.data.trim().slice(0, 24)}`);
  }
  return { buttons, texts };
}

/** The task map's glass is drawn by the graphics card in its own time, which the held clock knows nothing of. */
async function glass(w, log, label) {
  const map = w.page.locator(".gm:visible");
  if (!(await map.count())) return;
  const t = Date.now();
  while (!(await map.first().evaluate((el) => !!el.closest(".is-glass") || !!el.querySelector(".is-glass")))) {
    if (Date.now() - t > 30_000) {
      const card = await w.page.evaluate(() => {
        const gl = document.createElement("canvas").getContext("webgl2");
        return gl
          ? gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
          : "no webgl";
      });
      throw new Error(`the map has no glass (${card})`);
    }
    await new Promise((done) => {
      setTimeout(done, 50);
    });
    await w.run(0.1);
  }
  log(`${label}: glass after ${Date.now() - t} ms more`);
  // the fine picture, in pieces, and the plain cards' way out
  for (let i = 0; i < 20; i++) {
    await new Promise((done) => {
      setTimeout(done, 50);
    });
    await w.run(0.1);
  }
}

async function pictures(browser, url) {
  const themes = arg("--theme") ? [arg("--theme")] : ["dark", "paper"];
  const jobs = SIZES.flatMap((size) => themes.flatMap((theme) => picked(SCREENS).map((s) => ({ s, size, theme }))));
  const one = async ({ s, size, theme }) => {
    const label = `${s.name} (${theme === "dark" ? "dark" : "light"} ${size[0]})`;
    const w = await open(browser, url, { theme, size, scale: 2, label });
    try {
      try {
        await s.go(w);
        await w.run(1);
        await glass(w, log, label);
      } catch (e) {
        const msg = `"${label}" FAILED: ${e.message.split("\n")[0]}`;
        log(msg);
        failures.push(msg);
      }
      const name = `${s.name}-${theme === "dark" ? "dark" : "light"}-${size[0]}`.replaceAll(" ", "-");
      await w.page.screenshot({ path: path.join(out, `${name}.png`) });
      if (process.argv.includes("--edges"))
        fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(await w.page.evaluate(inkBoxes)));
      if (process.argv.includes("--controls"))
        fs.writeFileSync(path.join(out, `${name}.controls.json`), JSON.stringify(await w.page.evaluate(controls)));
    } finally {
      await w.page.context().close();
    }
  };
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (jobs.length) await one(jobs.shift());
    }),
  );
  log(`pictures: ${out}`);
}

async function lines(browser, url) {
  const script = path.join(here, "../layout/lines.js");
  const configs = [
    [[1440, 900], "en"],
    [[1100, 700], "zh-CN"],
  ];
  const jobs = configs.flatMap(([size, locale]) => picked(SCREENS).map((s) => ({ s, size, locale })));
  const total = jobs.length;
  const found = new Map();
  const sizes = {};
  const one = async ({ s, size, locale }) => {
    const label = `${s.name} (${locale} ${size[0]})`;
    const w = await open(browser, url, { theme: "paper", size, scale: 1, label, locale });
    try {
      try {
        await s.go(w);
        await w.run(1);
      } catch (e) {
        const detail = `"${label}" FAILED: ${e.message.split("\n")[0]}`;
        failures.push(detail);
        found.set(detail, { check: "scene failed", detail, scenes: [label] });
      }
      await w.page.addStyleTag({ content: "*, *::before, *::after { transition: none !important }" });
      await w.page.addScriptTag({ path: script });
      do {
        for (const f of await w.page.evaluate(() => window.__lines.check())) {
          const key = `${f.check} ${f.where}`;
          const known = found.get(key);
          if (f.hover !== undefined && f.hover !== null && !known) {
            // a plate that only the pointer brings out: does it really come?
            const el = w.page.locator(`[data-lines-hover="${f.hover}"]`).first();
            const b = await el.boundingBox();
            if (!b) continue;
            await w.page.mouse.move(b.x + Math.min(b.width / 2, 60), b.y + b.height / 2);
            if (!(await el.evaluate((e) => window.__lines.painted(e)))) continue;
          }
          if (known) {
            known.scenes.push(label);
            known.off = Math.max(known.off, f.off);
            continue;
          }
          const shot = `${String(found.size + 1).padStart(3, "0")}.png`;
          found.set(key, { ...f, shot, scenes: [label] });
          const view = w.page.viewportSize();
          const x = Math.max(0, f.box.x);
          const y = Math.max(0, f.box.y);
          const clip = {
            x,
            y,
            width: Math.min(view.width - x, f.box.width),
            height: Math.min(view.height - y, f.box.height),
          };
          await w.page.screenshot({ path: path.join(out, shot), clip }).catch(() => {});
        }
      } while (await w.page.evaluate(() => window.__lines.next()));
      for (const b of await w.page.evaluate(() => window.__lines.sizes())) {
        const kind = (sizes[b.kind] ??= {});
        const places = (kind[b.size] ??= {});
        places[b.where] = (places[b.where] ?? 0) + 1;
      }
    } finally {
      await w.page.context().close();
    }
  };
  const pages = Number(arg("--pages")) || 12;
  await Promise.all(
    Array.from({ length: pages }, async () => {
      while (jobs.length) await one(jobs.shift());
    }),
  );
  const list = [...found.values()].sort((a, b) => b.scenes.length - a.scenes.length);
  fs.writeFileSync(path.join(out, "lines.json"), JSON.stringify(list, null, 2));
  fs.writeFileSync(path.join(out, "sizes.json"), JSON.stringify(sizes, null, 2));
  log(`${list.length} places off their line in ${total} visits: ${path.join(out, "lines.json")}`);
}

const ffmpeg = (...args) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args], { stdio: "inherit" });

async function film(browser, url) {
  const theme = arg("--theme") ?? "dark";
  const moments = picked(MOMENTS);
  const queue = moments.map((m, i) => ({ ...m, dir: path.join(temp, String(i)) }));
  const parts = queue.map((m) => path.join(m.dir, "part.mp4"));
  const one = async (m) => {
    fs.mkdirSync(m.dir);
    const w = await open(browser, url, { theme, size: SIZES[0], scale: 1, label: m.name });
    const track = [];
    try {
      await m.before?.(w);
      // eslint-disable-next-line require-atomic-updates -- w is owned by this moment; before() completes before recording starts
      w.onFrame = async () => {
        if (track.length >= m.seconds * FPS) return;
        const file = path.join(m.dir, `${String(track.length).padStart(4, "0")}.jpg`);
        track.push({ ...w.pointer });
        await w.page.screenshot({ path: file, type: "jpeg", quality: 95 });
      };
      await m.go(w);
      const spare = m.seconds - track.length / FPS;
      if (spare < 0.2) log(`"${m.name}" needs more than its ${m.seconds} s`);
      await w.run(Math.max(0, spare));
    } finally {
      await w.page.context().close();
    }
    // the pointer is laid over the pictures: in the page it would be under menus and dialogs
    const moves = track.map(
      (p, i) => `${(i / FPS).toFixed(4)} overlay x ${p.x.toFixed(1)}, overlay y ${p.y.toFixed(1)};`,
    );
    fs.writeFileSync(path.join(m.dir, "moves.txt"), moves.join("\n"));
    const at = track[0];
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-framerate",
        String(FPS),
        "-i",
        "%04d.jpg",
        "-i",
        "../pointer.png",
        "-filter_complex",
        `[0]sendcmd=f=moves.txt[v];[v][1]overlay=x=${at.x}:y=${at.y},format=yuv420p`,
        "-c:v",
        "libx264",
        "-crf",
        "14",
        "-preset",
        "fast",
        "part.mp4",
      ],
      { cwd: m.dir, stdio: "inherit" },
    );
    log(`filmed "${m.name}"`);
  };
  const page = await browser.newPage({ viewport: { width: 20, height: 26 } });
  await page.setContent(
    `<body style="margin:0"><svg width="20" height="26" viewBox="0 0 20 26"><path d="M1.5 1.5v18l4.6-4.2 3 7 3.2-1.4-3-6.8h6.2z" fill="#111" stroke="#fff" stroke-width="1.5"/></svg>`,
  );
  await page.screenshot({ path: path.join(temp, "pointer.png"), omitBackground: true });
  await page.close();
  const rest = [...queue];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (rest.length) await one(rest.shift());
    }),
  );
  fs.writeFileSync(path.join(temp, "parts.txt"), parts.map((p) => `file '${p.replaceAll("\\", "/")}'`).join("\n"));
  ffmpeg("-f", "concat", "-safe", "0", "-i", path.join(temp, "parts.txt"), "-c", "copy", path.join(out, "film.mp4"));
  fs.writeFileSync(
    path.join(out, "film.json"),
    JSON.stringify(moments.map(({ name, seconds }) => ({ name, seconds }))),
  );
  log(`film: ${path.join(out, "film.mp4")}`);
}

const dist = path.resolve(arg("--dist") ?? path.join(temp, "dist"));
if (!arg("--dist")) {
  await build({ root: app, logLevel: "warn", build: { outDir: dist, emptyOutDir: true } });
  log("built");
}
const server = await preview({
  root: app,
  logLevel: "warn",
  build: { outDir: dist },
  preview: { port: await freePort(), host: "127.0.0.1", strictPort: true },
});
const browser = await launchBrowser({ headless: true, args: ["--disable-smooth-scrolling"] });
try {
  fs.mkdirSync(out, { recursive: true });
  const url = server.resolvedUrls.local[0];
  if (LINES) await lines(browser, url);
  else if (only !== "film") await pictures(browser, url);
  if (!LINES && only !== "pictures") await film(browser, url);
} finally {
  await browser.close();
  await server.close();
}
if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n${failures.map((f) => `  - ${f}`).join("\n")}`);
  process.exit(1);
}
