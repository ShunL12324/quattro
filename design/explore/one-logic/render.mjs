// From apps/gui, run node ../../design/explore/one-logic/render.mjs OUTPUT_DIRECTORY.
// Add wide dark narrow dusk to draw both sizes and themes. Add --project for project views.
// The left sides are captures of the project itself, served locally with the Shop fixture.
// The right sides only rearrange inert copies of those screens. No daemon is contacted.
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launchBrowser } from "../../../apps/gui/scripts/browser.mjs";
import { freePort } from "../../../apps/gui/scripts/layout/daemon.mjs";
import { chooseTab, taskList } from "../../../apps/gui/scripts/look/panel.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "../../../apps/gui");
const { build, preview } = await import(pathToFileURL(createRequire(path.join(app, "package.json")).resolve("vite")));
if (!process.argv[2]) throw new Error("Supply an output folder.");
const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
// With no profile selected this replays the first six comparisons.
const profiles = {
  original: [1440, 900, "paper", ""],
  wide: [1440, 900, "paper", "-1440-light"],
  narrow: [1100, 700, "paper", "-1100-light"],
  dusk: [1100, 700, "dark", "-1100-dark"],
  dark: [1440, 900, "dark", "-1440-dark"],
};
const project = process.argv.includes("--project");
const requested = process.argv.slice(3).filter((name) => name !== "--project");
if (!requested.length) requested.push("original");
for (const name of requested) if (!Object.hasOwn(profiles, name)) throw new Error("Unknown profile " + name);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-one-logic-"));
const dist = path.join(scratch, "dist");
const look = path.join(app, "scripts/look");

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
  // Let the project which shows an unanswered question also return that question in Decisions.
  const garden = find(60);
  elsewhere[60] = [
    say(garden.last_line.who, garden.last_line.text, 16, {
      id: 100002,
      group_id: 60,
      kind: "ask",
      mentions: ["boss"],
      ask: { prompt: garden.last_line.text, options: [] },
    }),
  ];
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
  const result = {
    text,
    message: message.id,
    by: "Fang",
    at: message.created_at,
  };
  Object.assign(
    cards.find((c) => c.id === 44),
    { result, updated_at: result.at },
  );
  cards.push(
    card(56, "Check that saved addresses still work", "todo", "Mei", 25, {
      parent: 41,
    }),
    card(54, "Check voucher codes after a refund", "todo", "Xiaoyu", 24, {
      parent: 41,
    }),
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
  closedSteps[0].result = {
    text: proof,
    by: "Mei",
    at: ago(60),
    message: 100001,
  };
}
const standin = fs
  .readFileSync(path.join(look, "standin.js"), "utf8")
  .replaceAll("here ? asks() : []", "here ? asks() : gid === 60 ? elsewhere[60] : []")
  .replace(
    /\}\)\(\);\s*$/,
    `(${seed.toString()})(groups, cards, card, ago, messages, elsewhere, closedSteps, say);})();`,
  );

async function capture(browser, url, { viewport, theme, suffix, shots, original }) {
  const context = await browser.newContext({
    viewport,
    locale: "en-US",
    reducedMotion: "reduce",
  });
  await context.clock.setFixedTime(new Date("2026-01-15T10:00:00"));
  await context.addInitScript((theme) => {
    localStorage.setItem("quattro.prefs", JSON.stringify({ locale: "en", theme, motion: "reduce" }));
  }, theme);
  await context.addInitScript({ content: standin });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  page.on("pageerror", (e) => console.error(e));
  await page.route(
    (u) => u.port !== new URL(url).port,
    (route) =>
      route.request().url().includes("checkout.svg")
        ? route.fulfill({
            path: path.join(look, "checkout.svg"),
            contentType: "image/svg+xml",
          })
        : route.abort(),
  );
  const click = async (selector, hasText) =>
    page
      .locator(selector + ":visible", { hasText })
      .first()
      .click();
  const settle = async () => {
    await page.mouse.move(1, viewport.height - 6);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(340);
  };
  async function take(name) {
    await settle();
    if (!project || ["main", "members", "knowledge", "decisions"].includes(name.split("-")[0])) {
      await page.screenshot({
        path: path.join(out, `${name.replace(/-([a-z]+)$/, suffix + "-$1")}.png`),
        animations: "disabled",
      });
    }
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
    if (await page.locator(".dock-toggle[aria-expanded=false]:visible").count()) await click(".dock-toggle");
    await take("return-today");
    if (project) {
      const w = { page, run: settle, click: (target) => target.click() };
      await click(".hq-card");
      await settle();
      await taskList(w);
      await take("main-today");
      await thread("Checkout on one page");
      await chooseTab(w, "members");
      await take("members-today");
      await chooseTab(w, "library");
      await take("knowledge-today");
      await taskList(w);
      await click(".rail .inbox");
      await page.locator(".inbox-item", { hasText: "Garden planner" }).waitFor();
      await take("decisions-today");
      await page.keyboard.press("Escape");
      await settle();
      await click(".task-card[data-task='41'] .task-body", "Checkout on one page");
      await take("task-today");
      await click(".thread-pane .quiet-line", "Closed");
      await click(".finished-row", "Prices with tax");
      await take("closed-today");
      return;
    }
    if (original) {
      await thread("Search feels slow");
      await page
        .locator(".composer-textarea:visible")
        .fill("@Hao Keep the ranking. Can we get below 100 ms without changing the results?");
      await page.locator(".composer-target:visible", { hasText: "To Hao" }).waitFor();
      await take("steer-today");
      await click(".dock-toggle");
      await take("steer-chat");
      await click(".dock-toggle");
    }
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
    if (original) {
      await click(".dock-toggle");
      await take("closed-chat");
    }
  } catch (e) {
    await page.screenshot({ path: path.join(out, "stopped.png") });
    throw e;
  } finally {
    await context.close();
  }
}

async function render(browser, url, profile) {
  const [width, height, theme, suffix] = profiles[profile];
  const viewport = { width, height };
  const original = profile === "original";
  const shots = new Map();
  await capture(browser, url, { viewport, theme, suffix, shots, original });
  const { arrange } = await import("./arrange.mjs");
  const { compare } = await import("./compare.mjs");
  const concepts = project
    ? {
        main: "main-today",
        members: "members-today",
        knowledge: "knowledge-today",
        decisions: "decisions-today",
      }
    : original
      ? {
          return: "return-today",
          steer: "steer-chat",
          check: "check-chat",
          long: "return-today",
          ask: "return-today",
          closed: "closed-chat",
          "long-full": "return-today",
        }
      : {
          check: "check-chat",
          return: "return-today",
          ask: "return-today",
          long: "return-today",
        };
  const page = await browser.newPage({
    viewport,
    locale: "en-US",
    reducedMotion: "reduce",
  });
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
    ...(project
      ? {
          back: await snapshot("task-today", ".page-head button"),
          fang: await snapshot("return-today", ".history .vrow:has-text('The address now') .av"),
        }
      : {
          record: await snapshot("check-today", ".task-view .task-history"),
          task: await snapshot("long-today", ".task-view"),
          question: await snapshot("ask-today", ".task-view"),
          face: await snapshot("check-today", ".task-owner-line .av"),
        }),
  };
  let questionTop;
  for (const [name, from] of Object.entries(concepts)) {
    await page.goto(url + "copy/" + from);
    await page.addStyleTag({ content: read("proposal.css") });
    await page.evaluate(() => document.fonts.ready);
    const result = await page.evaluate(arrange, { name, parts });
    if (result.questionTop !== undefined) {
      questionTop ??= result.questionTop;
      if (Math.abs(questionTop - result.questionTop) > 1) throw new Error(name + " – question moved in chat");
    }
    console.log(name, JSON.stringify(result));
    await page.screenshot({
      path: path.join(out, name + suffix + "-new.png"),
      animations: "disabled",
    });
  }
  await page.close();
  await compare(browser, out, { viewport, suffix, theme, concepts });
}

let server;
let browser;
try {
  await build({
    root: app,
    logLevel: "error",
    build: { outDir: dist, emptyOutDir: true },
  });
  server = await preview({
    root: app,
    logLevel: "error",
    build: { outDir: dist },
    preview: { port: await freePort(), host: "127.0.0.1", strictPort: true },
  });
  browser = await launchBrowser({
    headless: true,
    args: ["--disable-smooth-scrolling"],
  });
  const url = server.resolvedUrls.local[0];
  for (const profile of requested) await render(browser, url, profile);
} finally {
  await browser?.close();
  await server?.close();
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
