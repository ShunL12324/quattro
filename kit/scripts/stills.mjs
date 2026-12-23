// `node kit/scripts/stills.mjs`: draws src/assets/stills.webp and stills-light.webp with the lamp of src/shader.ts,
// one row per state and one column of the lamp's size per form, as avatar.tsx reads them. Run it after a change of
// the shader. The size matters: smaller stills are visibly soft on a scaled screen.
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
  const draw = async (theme) => {
    const [{ lampSize: side, makeLamp }, { forms }] = await Promise.all([
      import("/src/shader.ts"),
      import("/src/avatar.tsx"),
    ]);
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
  for (const [theme, file] of [
    ["dark", "stills.webp"],
    ["light", "stills-light.webp"],
  ]) {
    const webp = await page.evaluate(draw, theme);
    fs.writeFileSync(path.join(kit, "src/assets", file), Buffer.from(webp, "base64"));
  }
} finally {
  await browser.close();
  await server.close();
}
