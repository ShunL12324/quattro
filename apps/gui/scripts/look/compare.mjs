// Puts two sets of shoot.mjs side by side, with captions: every picture and the film that both have.
//
//   pnpm look:compare BEFORE AFTER OUT [--names "Today,Soft depth"]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { launchBrowser } from "../browser.mjs";

const at = process.argv.indexOf("--names");
const names = at > 0 ? process.argv[at + 1].split(",") : ["Before", "After"];
const [before, after, out] = process.argv.slice(2, 5).map((p) => p && !p.startsWith("--") && path.resolve(p));
if (!before || !after || !out || names.length !== 2) {
  console.error('pnpm look:compare BEFORE AFTER OUT [--names "Before,After"]');
  process.exit(2);
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-compare-"));
process.on("exit", () => fs.rmSync(temp, { recursive: true, force: true }));
fs.mkdirSync(out, { recursive: true });

const GAP = 16;
const HEAD = 56;
const html = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
/** Both names above their sides and what is shown in the middle; `below`: what comes under them. */
const sheet = (width, title, below = "") => `<style>
    body { margin: 0; background: #7d828a; color: #fff; font: 600 22px/${HEAD}px "Segoe UI", system-ui, sans-serif }
    .head { display: grid; grid-template-columns: 1fr auto 1fr; padding: 0 20px; height: ${HEAD}px; width: ${width - 40}px }
    .head :last-child { text-align: right }
    .pair { display: flex; gap: ${GAP}px }
    img { display: block; width: ${(width - GAP) / 2}px }
  </style>
  <div class="head"><span>${html(names[0])}</span><span>${html(title)}</span><span>${html(names[1])}</span></div>${below}`;

const browser = await launchBrowser({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 2 * 1440 + GAP, height: HEAD } });
  const draw = async (width, title, below, file) => {
    // (a file, not setContent: only a page from the disk may show pictures from the disk)
    const source = path.join(temp, "sheet.html");
    fs.writeFileSync(source, `<!doctype html><meta charset="utf-8" />${sheet(width, title, below)}`);
    await page.setViewportSize({ width, height: HEAD });
    await page.goto(pathToFileURL(source).href);
    await page.screenshot({ path: file, fullPage: true });
  };

  const pictures = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith(".png"));
  const both = pictures(before).filter((f) => fs.existsSync(path.join(after, f)));
  for (const f of both) {
    const width = 2 * Number(f.match(/-(\d+)\.png$/)[1]) + GAP;
    const imgs = [before, after].map((dir) => `<img src="${pathToFileURL(path.join(dir, f)).href}" />`);
    const title = f.replace(".png", "").replaceAll("-", " ");
    await draw(width, title, `<div class="pair">${imgs.join("")}</div>`, path.join(out, f));
  }
  console.log(`${both.length} pictures: ${out}`);

  const films = [before, after].map((dir) => path.join(dir, "film.mp4"));
  if (films.every((f) => fs.existsSync(f))) {
    const [a, b] = [before, after].map((dir) => fs.readFileSync(path.join(dir, "film.json"), "utf8"));
    if (a !== b) throw new Error("the two films have different moments: film both with the same version of the script");
    const inputs = [];
    let graph = `color=c=0x7d828a:s=${2 * 1440 + GAP}x${900 + HEAD}:r=60[ground]`;
    graph += `;[ground][0]overlay=0:${HEAD}:shortest=1[left];[left][1]overlay=${1440 + GAP}:${HEAD}[v0]`;
    let start = 0;
    for (const [i, m] of JSON.parse(a).entries()) {
      const strip = path.join(temp, `${i}.png`);
      await draw(2 * 1440 + GAP, m.name, "", strip);
      inputs.push("-i", strip);
      const end = start + m.seconds * 60;
      graph += `;[v${i}][${i + 2}]overlay=0:0:enable='between(n,${start},${end - 1})'[v${i + 1}]`;
      start = end;
    }
    graph += `;[v${inputs.length / 2}]format=yuv420p[v]`;
    const film = path.join(out, "film.mp4");
    const files = films.flatMap((f) => ["-i", f]);
    const code = ["-c:v", "libx264", "-crf", "18", "-preset", "fast", "-movflags", "+faststart"];
    const args = [
      "-y",
      "-loglevel",
      "error",
      ...files,
      ...inputs,
      "-filter_complex",
      graph,
      "-map",
      "[v]",
      ...code,
      film,
    ];
    execFileSync("ffmpeg", args, { stdio: "inherit" });
    console.log(`film: ${film}`);
  }
} finally {
  await browser.close();
}
