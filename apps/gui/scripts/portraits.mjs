// The chat's pictures of the members (design/figures), taken of the figures of the 3D view, so that both show the
// same character. Run it in apps/gui after a figure has changed: node scripts/portraits.mjs [FIGURE]...
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createServer } from "vite";

import { launchBrowser } from "./browser.mjs";

const gui = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(gui, "../../design/figures");
const SIZE = 160;

const page = `
import { DirectionalLight, HemisphereLight, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { People } from "/src/features/space/figures";
import { KNOWN } from "/src/features/space/figures-made";

const N = 1280;
const renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setSize(N, N, false);
const people = new People();
people.shadeOf("#000", 0);
people.fog.value.setRGB(0.4, 0.4, 0.4); // between the dark and the light theme: one picture serves both
const sun = new DirectionalLight("#fff", 1.8);
sun.position.set(-420, 900, 700);
const scene = new Scene().add(new HemisphereLight("#fff", "#777", 1.8), sun, people.group);
const eye = new PerspectiveCamera(20, 1, 0.1, 50);
eye.position.set(0, 1.66, 3.3);
eye.lookAt(0, 0.76, 0);
eye.updateMatrixWorld();

const canvas = (n) => Object.assign(document.createElement("canvas"), { width: n, height: n });
window.known = KNOWN;
window.portrait = (figure, size) => {
  people.set([{ id: figure, figure, act: "stand", x: 0, y: 0, z: 0, h: 1, turn: -0.3 }]);
  people.draw(0, true);
  renderer.render(scene, eye);
  const all = canvas(N).getContext("2d", { willReadFrequently: true });
  all.drawImage(renderer.domElement, 0, 0);
  const { data } = all.getImageData(0, 0, N, N);
  // the head and what is on it fill the picture, down to just under the chin
  const foot = N * 0.86;
  let [left, right, top] = [N, 0, N];
  for (let y = 0; y < foot; y++)
    for (let x = 0; x < N; x++)
      if (data[(y * N + x) * 4 + 3] > 8) [left, right, top] = [Math.min(left, x), Math.max(right, x), Math.min(top, y)];
  const side = Math.max(foot - top, right - left) * 1.03;
  let from = all.canvas;
  let [x, y, s] = [(left + right - side) / 2, foot - side, side];
  // (halved step by step: one large step would leave jagged edges)
  for (let n = size * 4; n >= size; n /= 2) {
    const to = canvas(n).getContext("2d");
    to.imageSmoothingQuality = "high";
    to.drawImage(from, x, y, s, s, 0, 0, n, n);
    [from, x, y, s] = [to.canvas, 0, 0, n];
  }
  return from.toDataURL("image/webp", 0.92);
};
`;

const server = await createServer({
  root: gui,
  logLevel: "error",
  server: { host: "127.0.0.1", hmr: false, watch: null },
  plugins: [
    {
      name: "portraits",
      enforce: "pre",
      resolveId: (id) => (id === "virtual:portraits" ? `${gui}/src/portraits.js` : undefined),
      load: (id) => (id.endsWith("/src/portraits.js") ? page : undefined),
      configureServer: (s) =>
        void s.middlewares.use("/portraits", (_, answer) => {
          answer.setHeader("content-type", "text/html");
          answer.end(`<!doctype html><script type="module" src="/@id/virtual:portraits"></script>`);
        }),
    },
  ],
});
await server.listen();
const browser = await launchBrowser({ channel: "chrome", headless: true, args: ["--use-angle=d3d11", "--enable-gpu"] });
try {
  const tab = await browser.newPage();
  tab.on("pageerror", (e) => console.error(e.message));
  await tab.goto(`${server.resolvedUrls.local[0]}portraits`);
  await tab.waitForFunction(() => window.portrait, null, { timeout: 30_000 });
  const asked = process.argv.slice(2);
  mkdirSync(out, { recursive: true });
  for (const figure of asked.length ? asked : await tab.evaluate(() => window.known)) {
    const url = await tab.evaluate(([f, size]) => window.portrait(f, size), [figure, SIZE]);
    writeFileSync(path.join(out, `${figure}.webp`), Buffer.from(url.split(",")[1], "base64"));
  }
} finally {
  await browser.close();
  await server.close();
}
