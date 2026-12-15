// Bakes 「银雕」's portrait filters into PNGs (vega's recipe): Chromium at 3x, 40 css px, transparent.
// usage: node bake.mjs <rawDir> <outDir> <form...>
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
// playwright-core from the app's dev dependencies
const req = createRequire(new URL("../../../apps/gui/package.json", import.meta.url));
const { chromium } = req("playwright-core");
const [srcDir, outDir, ...names] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const VARIANTS = {
  dark: [40, "brightness(1) drop-shadow(0 1px 1px #0004)"],
  light: [40, "brightness(.95) contrast(1.06) drop-shadow(0 1px 1px #16161d44)"],
};
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ deviceScaleFactor: 3, viewport: { width: 100, height: 100 } });
for (const name of names)
  for (const [variant, [size, filter]] of Object.entries(VARIANTS)) {
    const src = "data:image/png;base64," + fs.readFileSync(path.join(srcDir, name + ".png")).toString("base64");
    await page.setContent(`<html style="background:transparent"><body style="margin:0;background:transparent"><img id="i" src="${src}" style="display:block;width:${size}px;height:${size}px;object-fit:contain;filter:${filter}"></body></html>`);
    await page.waitForFunction(() => document.getElementById("i").complete);
    await page.locator("#i").screenshot({ path: path.join(outDir, `${name}-${variant}.png`), omitBackground: true });
  }
await browser.close();
