// `node kit/scripts/stills.mjs`: draws src/assets/stills-light.png with the lamp of src/shader.ts, one row per
// state and one 80px column per form, as avatar.tsx reads it. Run it after a change of the daylight shader.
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
  const png = await page.evaluate(async () => {
    const [{ makeLamp }, { forms }] = await Promise.all([import("/src/shader.ts"), import("/src/avatar.tsx")]);
    document.documentElement.dataset.theme = "light";
    const lamp = makeLamp(() => {});
    const canvas = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });
    const sheet = canvas(80 * forms.length, 320);
    for (const [y, light] of ["rest", "done", "ask", "work"].entries())
      for (const [x, form] of forms.entries()) {
        const one = canvas(80, 80);
        lamp.draw(one.getContext("2d"), await lamp.texture(form), form, 0, light);
        sheet.getContext("2d").drawImage(one, x * 80, y * 80);
      }
    return sheet.toDataURL("image/png").split(",")[1];
  });
  fs.writeFileSync(path.join(kit, "src/assets/stills-light.png"), Buffer.from(png, "base64"));
} finally {
  await browser.close();
  await server.close();
}
