// From apps/gui, run node ../../design/explore/one-logic/render.mjs OUTPUT_DIRECTORY.
// The left sides are captures of the project itself, served locally with the Shop fixture.
// The right sides only rearrange inert copies of those screens. No daemon is contacted.
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launchBrowser } from "../../../apps/gui/scripts/browser.mjs";
import { freePort } from "../../../apps/gui/scripts/layout/daemon.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "../../../apps/gui");
const { build, preview } = await import(pathToFileURL(createRequire(path.join(app, "package.json")).resolve("vite")));
if (!process.argv[2]) throw new Error("Supply an output folder.");
const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
const viewport = { width: 1440, height: 900 };
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-one-logic-"));
const dist = path.join(scratch, "dist");
const look = path.join(app, "scripts/look");
const shots = new Map();
const read = (file) => fs.readFileSync(path.join(here, file), "utf8");

// Keep both sides of each comparison on exactly the same fictional data.
function seed(groups, cards, card, ago, messages, elsewhere, closedSteps, say) {
  const find = (id) => groups.find((g) => g.id === id);
  find(3).work.steps = { done: 0, total: 0 };
  Object.assign(find(20), {
    last_message_id: 100001,
    unread_ids: [100001],
    last_line: { who: "Mei", text: find(20).result },
  });
  Object.assign(find(60), {
    waiting: 1,
    last_at: ago(16),
    last_line: { who: "Ana", text: "Which beds should get the afternoon sun?" },
  });
  const parent = cards.find((c) => c.id === 41);
  delete cards.find((c) => c.id === 52).parent;
  parent.children = [42, 43, 44, 45, 50, 54, 55, 56];
  const text = "The address now survives a reload.";
  const previous = messages.findIndex((m) => m.sender === "Lin" && m.text.startsWith("The three parts"));
  if (previous < 0) throw new Error("The Shop conversation changed. Choose a new insertion point.");
  const message = { ...say("Fang", text, 19), id: messages[previous].id };
  messages.splice(previous + 1, 0, message);
  messages.slice(previous + 1).forEach((m) => {
    m.id++;
  });
  find(2).last_message_id = messages.at(-1).id;
  find(2).unread_ids = messages.slice(previous + 1).map((m) => m.id);
  const result = { text, message: message.id, by: "Fang", at: message.created_at };
  Object.assign(
    cards.find((c) => c.id === 44),
    { result, updated_at: result.at },
  );
  cards.push(
    card(56, "Check that saved addresses still work", "todo", "Mei", 25, { parent: 41 }),
    card(54, "Check voucher codes after a refund", "todo", "Xiaoyu", 24, { parent: 41 }),
    card(55, "Try an order with a different billing address", "todo", "Jun", 25, { parent: 41 }),
  );
  find(2).work.steps.total += 3;
  cards.find((c) => c.id === 48).body =
    "We promise a full refund within 14 days. The order page must show the exact amount before the customer confirms.";
  const proof = "I checked on a 320 px phone. Both totals match the receipt, and the labels fit on one line.";
  elsewhere[20] = [
    say("boss", "On my phone I can only see the price before tax. Can we show both?", 92, { group_id: 20 }),
    say("Mei", proof, 60, { group_id: 20, id: 100001 }),
  ];
  closedSteps[0].result = { text: proof, by: "Mei", at: ago(60), message: 100001 };
}
const standin = fs
  .readFileSync(path.join(look, "standin.js"), "utf8")
  .replace(
    /\}\)\(\);\s*$/,
    `(${seed.toString()})(groups, cards, card, ago, messages, elsewhere, closedSteps, say);})();`,
  );

async function capture(browser, url) {
  const context = await browser.newContext({ viewport, locale: "en-US", reducedMotion: "reduce" });
  await context.clock.setFixedTime(new Date("2026-01-15T10:00:00"));
  await context.addInitScript(() => {
    localStorage.setItem("quattro.prefs", JSON.stringify({ locale: "en", theme: "paper", motion: "reduce" }));
  });
  await context.addInitScript({ content: standin });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  page.on("pageerror", (e) => console.error(e));
  await page.route(
    (u) => u.port !== new URL(url).port,
    (route) =>
      route.request().url().includes("checkout.svg")
        ? route.fulfill({ path: path.join(look, "checkout.svg"), contentType: "image/svg+xml" })
        : route.abort(),
  );
  const click = async (selector, hasText) =>
    page
      .locator(selector + ":visible", { hasText })
      .first()
      .click();
  const settle = async () => {
    await page.mouse.move(1, 894);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(340);
  };
  async function take(name) {
    await settle();
    await page.screenshot({ path: path.join(out, `${name}.png`), animations: "disabled" });
    const html = await page.evaluate(() => {
      const copy = document.documentElement.cloneNode(true);
      const nodes = copy.querySelectorAll("*");
      document.documentElement.querySelectorAll("*").forEach((el, i) => {
        if (el.scrollTop) nodes[i].dataset.scroll = el.scrollTop;
        if (el instanceof HTMLTextAreaElement) nodes[i].textContent = el.value;
      });
      copy.querySelectorAll("script,link[rel=modulepreload]").forEach((e) => e.remove());
      return "<!doctype html>" + copy.outerHTML;
    });
    shots.set(name, html);
    console.log("Captured", name);
  }
  const thread = async (name) => {
    await click(".thread-pane .thread-row", name);
    await settle();
  };
  try {
    await page.goto(url + "?daemon=1&token=none");
    await click(".rail .group-row", "Shop");
    await thread("Checkout on one page");
    await take("return-today");
    await thread("Search feels slow");
    await page
      .locator(".composer-textarea:visible")
      .fill("@Hao Keep the ranking. Can we get below 100 ms without changing the results?");
    await page.locator(".composer-target:visible", { hasText: "To Hao" }).waitFor();
    await take("steer-today");
    await click(".dock-toggle");
    await take("steer-chat");
    await click(".dock-toggle");
    await thread("Shop in Dutch and German");
    await take("check-chat");
    await click(".task-tab .quiet-line", "Finished");
    await click(".finished-row", "The cart in both languages");
    await take("check-today");
    await thread("Checkout on one page");
    await click(".task-card[data-task='41'] .task-body", "Checkout on one page");
    await take("long-today");
    await click(".task-section[data-section='asked'] .task-body");
    await take("ask-today");
    await click(".thread-pane .quiet-line", "Closed");
    await click(".finished-row", "Prices with tax");
    await take("closed-today");
    await click(".dock-toggle");
    await take("closed-chat");
  } catch (e) {
    await page.screenshot({ path: path.join(out, "stopped.png") });
    throw e;
  } finally {
    await context.close();
  }
}

let server;
let browser;
try {
  await build({ root: app, logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
  server = await preview({
    root: app,
    logLevel: "error",
    build: { outDir: dist },
    preview: { port: await freePort(), host: "127.0.0.1", strictPort: true },
  });
  browser = await launchBrowser({ headless: true, args: ["--disable-smooth-scrolling"] });
  const url = server.resolvedUrls.local[0];
  await capture(browser, url);
  const { arrange } = await import("./arrange.mjs");
  const { compare } = await import("./compare.mjs");
  const concepts = {
    return: "return-today",
    steer: "steer-chat",
    check: "check-chat",
    long: "return-today",
    ask: "return-today",
    closed: "closed-chat",
    "long-full": "return-today",
  };
  const page = await browser.newPage({ viewport, locale: "en-US", reducedMotion: "reduce" });
  await page.route(url + "copy/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: shots.get(route.request().url().split("/").at(-1)),
    }),
  );
  const snapshot = async (id, selector) => {
    await page.goto(url + "copy/" + id);
    return page
      .locator(selector + ":visible")
      .first()
      .evaluate((el) => el.outerHTML);
  };
  const parts = {
    closed: await snapshot("closed-today", ".thread-row[data-group='20']"),
    record: await snapshot("check-today", ".task-view .task-history"),
    task: await snapshot("long-today", ".task-view"),
    question: await snapshot("ask-today", ".task-view"),
    face: await snapshot("check-today", ".task-owner-line .av"),
  };
  for (const [name, from] of Object.entries(concepts)) {
    await page.goto(url + "copy/" + from);
    await page.addStyleTag({ content: read("proposal.css") });
    await page.evaluate(() => document.fonts.ready);
    const result = await page.evaluate(arrange, { name, parts });
    console.log(name, JSON.stringify(result));
    await page.screenshot({ path: path.join(out, name + "-new.png"), animations: "disabled" });
  }
  await page.close();
  await compare(browser, out);
} finally {
  await browser?.close();
  await server?.close();
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
