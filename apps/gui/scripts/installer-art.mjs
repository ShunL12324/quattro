// `node scripts/installer-art.mjs`: renders the bundle icons and the installer artwork from their
// sources, so every file is drawn at its own size instead of scaled from another one.
// - icons/: the app icon (design/js/lib/logo.js appIcon, which draws small sizes with a bigger,
//   heavier mark) as icon.ico (16–256), icon.icns (16–1024, PNG entries) and the PNGs Tauri lists.
// - installer/: the NSIS sidebar and header (24-bit BMP, 1:1 with their slots) and the DMG
//   background (one TIFF with 1x and 2x, from src-tauri/installer/art.html).
// Needs Chrome or Edge (playwright-core, as `pnpm layout`).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import zlib from "node:zlib";

import { chromium } from "playwright-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const tauri = path.resolve(here, "../src-tauri");
const repo = path.resolve(here, "../../..");
const icons = path.join(tauri, "icons");
const installer = path.join(tauri, "installer");

/** RGBA pixels of a PNG as Chrome writes it (8-bit RGB or RGBA, not interlaced). */
function decodePng(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let type = 0;
  const data = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const kind = buf.toString("ascii", pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (kind === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      type = body[9];
      if (body[8] !== 8 || body[12] !== 0 || (type !== 2 && type !== 6)) throw new Error("unexpected PNG format");
    } else if (kind === "IDAT") data.push(body);
    pos += len + 12;
  }
  const bpp = type === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(data));
  const stride = width * bpp;
  const px = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const add = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      line[i] = (line[i] + add) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      px[o] = line[x * bpp];
      px[o + 1] = line[x * bpp + 1];
      px[o + 2] = line[x * bpp + 2];
      px[o + 3] = bpp === 4 ? line[x * bpp + 3] : 255;
    }
    prev = line;
  }
  return { width, height, px };
}

/** A 24-bit BMP (what NSIS's MUI pages take). */
function bmp({ width, height, px }) {
  const stride = Math.ceil((width * 3) / 4) * 4;
  const out = Buffer.alloc(54 + stride * height);
  out.write("BM", 0, "ascii");
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(stride * height, 34);
  out.writeInt32LE(3780, 38); // 96 dpi
  out.writeInt32LE(3780, 42);
  for (let y = 0; y < height; y++) {
    const row = 54 + (height - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      out[row + x * 3] = px[o + 2];
      out[row + x * 3 + 1] = px[o + 1];
      out[row + x * 3 + 2] = px[o];
    }
  }
  return out;
}

/** An icon entry as a 32-bit DIB (icons under 256 px; every Windows reader takes these). */
function dib({ width, height, px }) {
  const mask = Math.ceil(width / 32) * 4 * height;
  const out = Buffer.alloc(40 + width * height * 4 + mask);
  out.writeUInt32LE(40, 0);
  out.writeInt32LE(width, 4);
  out.writeInt32LE(height * 2, 8);
  out.writeUInt16LE(1, 12);
  out.writeUInt16LE(32, 14);
  out.writeUInt32LE(width * height * 4 + mask, 20);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const d = 40 + ((height - 1 - y) * width + x) * 4;
      out[d] = px[o + 2];
      out[d + 1] = px[o + 1];
      out[d + 2] = px[o];
      out[d + 3] = px[o + 3];
    }
  }
  return out;
}

/** icon.ico: DIB entries, the 256 px one as PNG. */
function ico(pngs) {
  const entries = [...pngs.entries()].sort(([a], [b]) => a - b);
  const blobs = entries.map(([size, png]) => (size >= 256 ? png : dib(decodePng(png))));
  const head = Buffer.alloc(6 + 16 * entries.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(entries.length, 4);
  let offset = head.length;
  entries.forEach(([size], i) => {
    const e = 6 + 16 * i;
    head[e] = size >= 256 ? 0 : size;
    head[e + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(blobs[i].length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += blobs[i].length;
  });
  return Buffer.concat([head, ...blobs]);
}

/** icon.icns with PNG entries: each OSType names a pixel size (and whether it is the @2x one). */
const ICNS = [
  ["icp4", 16],
  ["ic11", 32],
  ["icp5", 32],
  ["ic12", 64],
  ["ic07", 128],
  ["ic13", 256],
  ["ic08", 256],
  ["ic14", 512],
  ["ic09", 512],
  ["ic10", 1024],
];
function icns(pngs) {
  const parts = ICNS.map(([type, size]) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, "ascii");
    head.writeUInt32BE(pngs.get(size).length + 8, 4);
    return Buffer.concat([head, pngs.get(size)]);
  });
  const head = Buffer.alloc(8);
  head.write("icns", 0, "ascii");
  head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

/**
 * A TIFF holding the same picture at 1x and 2x (Deflate, RGB), each tagged with its density
 * (72 and 144 dpi): Finder draws a DMG background from it sharply on Retina screens, as
 * `tiffutil -cathidpicheck` would make it, but on any system.
 */
function hidpiTiff(images) {
  const tags = (img, data, extra) => [
    [256, 4, 1, img.width],
    [257, 4, 1, img.height],
    [258, 3, 3, extra.bits],
    [259, 3, 1, 8],
    [262, 3, 1, 2],
    [273, 4, 1, extra.data],
    [277, 3, 1, 3],
    [278, 4, 1, img.height],
    [279, 4, 1, data.length],
    [282, 5, 1, extra.res],
    [283, 5, 1, extra.res],
    [284, 3, 1, 1],
    [296, 3, 1, 2],
  ];
  const chunks = [];
  let size = 8;
  const put = (buf) => {
    const at = size;
    chunks.push(buf);
    size += buf.length + (buf.length % 2);
    if (buf.length % 2) chunks.push(Buffer.alloc(1));
    return at;
  };
  const ifds = images.map(({ width, height, px }, i) => {
    const rgb = Buffer.alloc(width * height * 3);
    for (let p = 0; p < width * height; p++) px.copy(rgb, p * 3, p * 4, p * 4 + 3);
    const data = zlib.deflateSync(rgb, { level: 9 });
    const bits = put(Buffer.from([8, 0, 8, 0, 8, 0]));
    const r = Buffer.alloc(8);
    r.writeUInt32LE(72 * (i + 1), 0);
    r.writeUInt32LE(1, 4);
    const res = put(r);
    const at = put(data);
    return { img: { width, height }, data, extra: { bits, res, data: at } };
  });
  // the IFDs, chained, after the data
  const offsets = [];
  let next = size;
  for (const f of ifds) {
    offsets.push(next);
    next += 2 + 12 * tags(f.img, f.data, f.extra).length + 4;
  }
  ifds.forEach((f, i) => {
    const list = tags(f.img, f.data, f.extra);
    const ifd = Buffer.alloc(2 + 12 * list.length + 4);
    ifd.writeUInt16LE(list.length, 0);
    list.forEach(([tag, type, count, value], j) => {
      const e = 2 + 12 * j;
      ifd.writeUInt16LE(tag, e);
      ifd.writeUInt16LE(type, e + 2);
      ifd.writeUInt32LE(count, e + 4);
      if (type === 3 && count === 1) ifd.writeUInt16LE(value, e + 8);
      else ifd.writeUInt32LE(value, e + 8);
    });
    ifd.writeUInt32LE(i + 1 < offsets.length ? offsets[i + 1] : 0, 2 + 12 * list.length);
    chunks.push(ifd);
  });
  const head = Buffer.from([0x49, 0x49, 42, 0, 0, 0, 0, 0]);
  head.writeUInt32LE(offsets[0], 4);
  return Buffer.concat([head, ...chunks]);
}

const browser = await chromium
  .launch({ channel: process.env.LAYOUT_BROWSER ?? "chrome" })
  .catch(() => chromium.launch({ channel: "msedge" }));
try {
  // the app icon, each size drawn at that size
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(path.join(installer, "art.html")).href);
  const icon = async (size, platform) => {
    await page.setViewportSize({ width: Math.max(size, 64), height: Math.max(size, 64) });
    await page.evaluate(
      ({ size, platform }) => {
        document.body.style.cssText = "margin:0;padding:0;background:transparent;display:block";
        document.body.innerHTML = `<div id="icon" style="width:${size}px;height:${size}px">${QLogo.appIcon({ size, platform })}</div>`;
      },
      { size, platform },
    );
    return page.locator("#icon").screenshot({ omitBackground: true });
  };
  const win = new Map();
  for (const size of [16, 20, 24, 32, 40, 48, 64, 256]) win.set(size, await icon(size, "windows"));
  fs.writeFileSync(path.join(icons, "icon.ico"), ico(win));
  const mac = new Map();
  for (const size of [16, 32, 64, 128, 256, 512, 1024]) mac.set(size, await icon(size, "mac"));
  fs.writeFileSync(path.join(icons, "icon.icns"), icns(mac));
  // the PNGs Tauri lists (Linux, the window icon) and the Windows Store tiles
  const pngs = {
    "32x32.png": 32,
    "64x64.png": 64,
    "128x128.png": 128,
    "128x128@2x.png": 256,
    "icon.png": 512,
    "StoreLogo.png": 50,
    "Square30x30Logo.png": 30,
    "Square44x44Logo.png": 44,
    "Square71x71Logo.png": 71,
    "Square89x89Logo.png": 89,
    "Square107x107Logo.png": 107,
    "Square142x142Logo.png": 142,
    "Square150x150Logo.png": 150,
    "Square284x284Logo.png": 284,
    "Square310x310Logo.png": 310,
  };
  for (const [name, size] of Object.entries(pngs))
    fs.writeFileSync(path.join(icons, name), await icon(size, "windows"));

  // the installer boards
  const dmg = [];
  for (const scale of [1, 2]) {
    const art = await browser.newPage({ deviceScaleFactor: scale });
    await art.goto(pathToFileURL(path.join(installer, "art.html")).href);
    await art.evaluate(() => document.fonts.ready);
    if (scale === 1) {
      fs.writeFileSync(
        path.join(installer, "nsis-sidebar.bmp"),
        bmp(decodePng(await art.locator("#sidebar").screenshot())),
      );
      fs.writeFileSync(
        path.join(installer, "nsis-header.bmp"),
        bmp(decodePng(await art.locator("#header").screenshot())),
      );
    }
    dmg.push(decodePng(await art.locator("#dmg").screenshot()));
    await art.close();
  }
  fs.writeFileSync(path.join(installer, "dmg-background.tiff"), hidpiTiff(dmg));
} finally {
  await browser.close();
}
console.log(`icons and installer art written to ${path.relative(repo, tauri)}`);
