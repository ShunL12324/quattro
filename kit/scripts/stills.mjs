// `node kit/scripts/stills.mjs`: draws src/assets/stills/ with the lamp of src/shader.ts, one row per state and one
// column per form, as avatar.tsx reads them, and writes src/stills.css, which picks among them. Run it after a change
// of the shader. There is a sheet for the exact pixels of every avatar size on every usual screen scale, because
// a still that the browser scales is soft or frayed.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";
import { createServer } from "vite";

const kit = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = await createServer({ root: kit, logLevel: "error", server: { port: 0 } });
await server.listen();
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.goto(server.resolvedUrls.local[0]);
  const draw = async ([theme, side]) => {
    const [{ makeLamp }, { forms }] = await Promise.all([import("/src/shader.ts"), import("/src/avatar.tsx")]);
    document.documentElement.dataset.theme = theme;
    const lamp = makeLamp(() => {});
    const canvas = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });
    const sheet = canvas(side * forms.length, side * 4);
    for (const [y, light] of ["rest", "done", "ask", "work"].entries())
      for (const [x, form] of forms.entries()) {
        const one = canvas(side, side);
        lamp.draw(one.getContext("2d"), await lamp.texture(form), form, 0, light);
        sheet.getContext("2d").drawImage(one, x * side, y * side);
      }
    // quality 1 is lossless
    return sheet.toDataURL("image/webp", 1).split(",")[1];
  };
  const sizes = [24, 28, 36, 40];
  const scales = [1, 1.25, 1.5, 2];
  const largest = 120; // 3x and more
  const sides = [...new Set([...sizes.flatMap((size) => scales.map((scale) => size * scale)), largest])];
  // Written at the end: the dev server reloads the page over a changed file.
  const sheets = [];
  for (const theme of ["dark", "light"])
    for (const side of sides) sheets.push([`${theme}-${side}.webp`, await page.evaluate(draw, [theme, side])]);
  const dir = path.join(kit, "src/assets/stills");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir);
  for (const [file, webp] of sheets) fs.writeFileSync(path.join(dir, file), Buffer.from(webp, "base64"));

  const rule = (theme, size) => {
    const set = [...scales.map((scale) => [size * scale, scale]), [largest, 3]]
      .map(([side, scale]) => `    url("./assets/stills/${theme}-${side}.webp") ${scale}x`)
      .join(",\n");
    const root = theme === "light" ? ':where([data-theme="light"]) ' : "";
    return `${root}.avatar[data-size="${size}"] {\n  background-image: image-set(\n${set}\n  );\n}\n`;
  };
  const css = ["dark", "light"].flatMap((theme) => sizes.map((size) => rule(theme, size)));
  fs.writeFileSync(path.join(kit, "src/stills.css"), `/* Written by scripts/stills.mjs. */\n${css.join("\n")}`);
} finally {
  await browser.close();
  await server.close();
}
