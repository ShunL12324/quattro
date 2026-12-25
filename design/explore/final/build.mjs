// Turns this folder into ../final.html, one file that opens by a double click.
// Run in apps/gui, where vite lives: node ../../design/explore/right-panel/build.mjs
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const vite = createRequire(path.join(root, "apps/gui/package.json")).resolve("vite");
const { build } = await import(pathToFileURL(vite));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "final-"));
await build({
  root: here,
  configFile: false,
  logLevel: "warn",
  base: "./",
  assetsInclude: ["**/*.bin"],
  resolve: { alias: { "@design": path.join(root, "design"), "three/addons": path.join(root, "apps/gui/node_modules/three/examples/jsm"), three: path.join(root, "apps/gui/node_modules/three") } },
  build: { outDir: out, emptyOutDir: true, chunkSizeWarningLimit: 1e6, assetsInlineLimit: (f) => !f.endsWith(".woff2"), cssCodeSplit: false, modulePreload: false },
});
const dir = path.join(out, "assets");
const get = (x) => fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith(x))), "utf8");
const css = get(".css").replace(/@font-face\s*\{[^}]*\}/g, "");
const js = get(".js").replace(/<\/script/g, "<\\/script");
const html = fs
  .readFileSync(path.join(out, "index.html"), "utf8")
  .replace(/<script[^>]*><\/script>/g, "")
  .replace(/<link rel="stylesheet"[^>]*>/g, "")
  .replace("</head>", () => `<style>${css}</style></head>`)
  .replace("</body>", () => `<script type="module">${js}</script></body>`);
fs.writeFileSync(path.join(here, "../final.html"), html);
fs.rmSync(out, { recursive: true });
