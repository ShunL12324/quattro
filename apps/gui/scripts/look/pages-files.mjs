// The screens of a project's changes and knowledge, and of the viewers, in the states the stand-in
// (standin.js) does not have by itself: much, nothing, still loading, not readable. scenes.mjs takes them in.
import path from "node:path";
import { fileURLToPath } from "node:url";

import { openPlace } from "./panel.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const at = (w, selector, hasText) => w.page.locator(`${selector}:visible`, hasText && { hasText }).first();
/** One entry of the menu behind the last button that `button` finds. */
async function choose(w, button, nth) {
  await w.click(button);
  await w.run(0.3);
  await w.click(w.page.locator(".menu:visible .menu-item").nth(nth));
}
/** Up the chat, to the message with the picture. */
async function picture(w) {
  await w.point(at(w, ".history"));
  const it = w.page.locator(".history .sheet:has(.sheet-preview img)");
  for (let n = 0; n < 40 && !(await it.count()); n++) {
    await w.page.mouse.wheel(0, -200);
    await w.run(0.1);
  }
  await w.run(0.4);
  await w.click(it.first());
  await w.run(0.4);
  // the chat may still have moved under the first click
  if (!(await w.page.locator(".viewer").count())) await w.click(it.first());
}
async function open(w, place) {
  await openPlace(w, place);
  await w.run(0.6);
}

/** In the page: answers of the stand-in are replaced. `state` maps a path's end to "wait", "fail" or an answer. */
function answers({ state }) {
  const before = window.fetch;
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const DOC = `# Payment providers

Which provider does what for the shop, and what it costs us.

## In use

| Provider | For | Fee | Paid out |
| --- | --- | ---: | --- |
| Northpay | Cards | 1.4 % + 0.25 | Every day |
| Tern | Bank transfer | 0.35 | Every Monday |
| Later | Pay in 30 days | 2.9 % + 0.30 | After 14 days |

## Rules

- A refund goes back **the way it was paid**, never as a voucher.
- Test cards are in \`tests/cards.json\`. Real ones never go into a test.
- Northpay answers a payment within two seconds. After five we show "Still working on it".

> The fees are those of the contract of 1 January. They change once a year.

\`\`\`ts
const fee = provider.part * total + provider.fixed;
\`\`\`

1. Ask the provider for a trial account.
2. Add it to \`providers.ts\`.
3. Let two people pay with it before customers see it.
`;
  const docs = [
    ["payment-providers.md", "Which provider does what, and its fees", "Xiaoyu", 900, 2600],
    ["tone-of-voice.md", "How the shop talks to customers", "Fang", 2000, 1800],
    ["rules/refunds.md", "When money goes back, and who decides", "Mei", 4100, 3100],
    ["rules/names-in-code.md", "", "Hao", 9000, 900],
    [
      "rules/what-we-never-change-without-asking-the-shop-first.md",
      "The five places where a change needs a yes from the shop, and why",
      "Fang",
      12000,
      5200,
    ],
    ["research/checkout-interviews.md", "Nine customers, what stopped them", "Bo", 14000, 18400],
    ["research/competitors.pdf", "Checkout of six other shops", "Bo", 15000, 2_400_000],
    ["pictures/checkout-first-idea.svg", "The first drawing of the page", "Dawei", 16000, 48_000],
  ].map(([name, summary, by, min, size]) => ({ name, summary, by, updated_at: ago(min), size }));
  const file = (p, status, added, removed) => ({ path: p, status, added, removed });
  const commit = (sha, subject, author, min) => ({
    sha,
    short: sha.slice(0, 7),
    subject,
    author,
    committed_at: ago(min),
    at: ago(min),
  });
  const root = (more) => ({
    path: "C:/work/shop",
    name: "shop",
    kind: "repo",
    branch: "main",
    base: null,
    files: [],
    ahead: [],
    ahead_total: 0,
    recent: [],
    ...more,
  });
  const many = Array.from({ length: 240 }, (_, i) =>
    file(
      `src/${["checkout", "search", "account", "stock", "mail"][i % 5]}/parts/${["Row", "List", "Total", "Head", "Field", "Note"][i % 6]}${i}.tsx`,
      "MADMMRMM"[i % 8],
      (i * 7) % 90,
      (i * 5) % 40,
    ),
  );
  // one line without a space, as a built file has it
  const PACKED = "function(e,t){return(e=t.prices[e]||0)&&e*t.count},".repeat(16);
  // more than the daemon sends: 7000 lines out and in, of which the page gets the first part
  const PRICES = Array.from({ length: 7000 }, (_, i) => `-  { "id": ${i}, "price": ${(i * 37) % 900}, "tax": 19 },`);
  const NEW_PRICES = PRICES.slice(0, 2665).map((l) => l.replace("-", "+").replace("19", "20"));
  const KINDS = {
    "/changes": {
      many: { roots: [root({ files: many })], roots_hidden: 0, placed: true },
      large: { roots: [root({ files: [file("src/prices.json", "M", 7000, 7000)] })], roots_hidden: 0, placed: true },
      clean: {
        roots: [
          root({
            recent: [
              commit("4c1be2207a", "Search keeps what was typed when you go back", "Hao", 31),
              commit("9d02c1ab31", "Prices in the list line up", "Xiaoyu", 130),
            ],
          }),
        ],
        roots_hidden: 0,
        placed: true,
      },
      none: { roots: [], roots_hidden: 0, placed: true },
    },
    "/diff": {
      large: {
        text: `diff --git a/src/prices.json b/src/prices.json\n--- a/src/prices.json\n+++ b/src/prices.json\n@@ -1,7000 +1,7000 @@\n${[...PRICES, ...NEW_PRICES].join("\n")}\n… (diff truncated)`,
        added: 7000,
        removed: 7000,
      },
      packed: {
        text: `diff --git a/shop.js b/shop.js\n--- a/shop.js\n+++ b/shop.js\n@@ -1,3 +1,3 @@\n "use strict";\n-${PACKED}\n+${PACKED}\n export { total };\n`,
      },
    },
    "/library": { much: docs, empty: [] },
    "/library/doc": {
      much: (q) => {
        const d = docs.find((x) => x.name === q.get("name")) ?? docs[0];
        return { ...d, path: `C:/work/${d.name}`, text: d.name.endsWith(".md") ? DOC : null };
      },
    },
    "/library/versions": {
      much: [180, 1500, 9000].map((min, i) => ({ id: `v${i}`, saved_at: ago(min), size: 2400 - i * 300 })),
      empty: [],
    },
    "/library/batch": { much: { undo: { ops: [] } } },
  };
  window.lookFiles = { ...window.lookFiles, ...state };
  if (window.lookFilesOn) return;
  window.lookFilesOn = true;
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : (input.url ?? String(input)), location.href);
    const end = url.pathname.replace(/^.*\/groups\/\d+/, "");
    const asked = window.lookFiles[end];
    if (!asked || url.origin === location.origin) return before(input, init);
    if (asked === "wait") return new Promise(() => {});
    if (asked === "fail")
      return new Response(JSON.stringify({ error: "Access is denied. (os error 5)" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    const made = KINDS[end][asked];
    return new Response(JSON.stringify(typeof made === "function" ? made(url.searchParams) : made), {
      headers: { "content-type": "application/json" },
    });
  };
}

const MUCH = {
  "/library": "much",
  "/library/doc": "much",
  "/library/versions": "much",
  "/library/batch": "much",
};
/** The answers for one screen; pictures of files are the stand-in's drawing. */
async function given(w, state = {}) {
  await w.page.route(/(\.svg|%2Fcheckout\.svg)/, (route) =>
    route.request().url().includes("127.0.0.1:1/") || route.request().url().includes("localhost:1/")
      ? route.fulfill({ path: path.join(here, "checkout.svg"), contentType: "image/svg+xml" })
      : route.fallback(),
  );
  await w.page.evaluate(answers, { state: { ...MUCH, ...state } });
}
const screen = (name, state, go) => ({
  name,
  async go(w) {
    await given(w, state);
    await go(w);
    await w.run(0.8);
  },
});
/** Another project, whose changes have not been read yet. */
async function elsewhere(w) {
  await w.click(at(w, ".rail button", "Garden planner"));
  await w.run(1.5);
}
const doc = (w, text) => at(w, ".document", text);
const reader = (w) => w.page.locator(".detail-page:visible:not(.leaving)").last();
const row = (w, text) => at(w, ".tree-row", text);
/** The changes with the first card's rows in sight: in the panel they start folded. */
async function openChanges(w) {
  await open(w, "changes");
  await w.run(0.6);
  if (!(await w.page.locator(".change-row:visible").count())) {
    await w.click(w.page.locator(".change-head:visible").first());
    await w.run(0.4);
  }
}
/** The first changed file, in its page. */
async function firstChange(w) {
  await openChanges(w);
  await w.click(w.page.locator(".change-row:visible").first());
}
const file = (name, state, text) =>
  screen(name, state, async (w) => {
    await open(w, "files");
    await w.click(row(w, text));
  });

export const FILES_SCREENS = [
  screen("changes many files", { "/changes": "many" }, async (w) => {
    await open(w, "changes");
  }),
  screen("changes all committed", { "/changes": "clean" }, async (w) => {
    await elsewhere(w);
    await open(w, "changes");
  }),
  screen("changes one file", {}, firstChange),
  screen("changes large file", { "/changes": "large", "/diff": "large" }, async (w) => {
    await elsewhere(w);
    await firstChange(w);
  }),
  screen("changes long line", { "/diff": "packed" }, firstChange),
  screen("changes side by side", {}, async (w) => {
    await firstChange(w);
    await w.run(0.6);
    await choose(w, reader(w).locator(".page-tools button").last(), 1);
  }),
  screen("changes of a branch", {}, async (w) => {
    await openChanges(w);
    await w.click(w.page.locator(".change-row:visible", { hasText: /not yet merged|未合并|尚未合/ }).first());
  }),
  screen("changes diff loading", { "/diff": "wait" }, firstChange),
  screen("changes diff failed", { "/diff": "fail" }, firstChange),
  screen("files tree", {}, async (w) => {
    await open(w, "files");
    await w.click(row(w, "src"));
  }),
  file("files document", {}, "README"),
  screen("knowledge list", {}, (w) => open(w, "library")),
  screen("knowledge no match", {}, async (w) => {
    await open(w, "library");
    await w.click(at(w, ".library-filter input"));
    await w.page.keyboard.type("invoice");
  }),
  screen("knowledge match", {}, async (w) => {
    await open(w, "library");
    await w.click(at(w, ".library-filter input"));
    await w.page.keyboard.type("ref");
  }),
  screen("knowledge none", { "/library": "empty" }, (w) => open(w, "library")),
  screen("knowledge loading", { "/library": "wait" }, (w) => open(w, "library")),
  screen("knowledge failed", { "/library": "fail" }, (w) => open(w, "library")),
  screen("knowledge document", {}, async (w) => {
    await open(w, "library");
    await w.click(doc(w, "payment-providers"));
  }),
  screen("knowledge versions", {}, async (w) => {
    await open(w, "library");
    await w.click(doc(w, "payment-providers"));
    await w.run(0.6);
    await choose(w, reader(w).locator(".page-tools button").last(), 0);
  }),
  screen("knowledge versions failed", { "/library/versions": "fail" }, async (w) => {
    await open(w, "library");
    await w.click(doc(w, "payment-providers"));
    await w.run(0.6);
    await choose(w, reader(w).locator(".page-tools button").last(), 0);
  }),
  screen("knowledge edit", {}, async (w) => {
    await open(w, "library");
    await w.click(doc(w, "payment-providers"));
    await w.run(0.6);
    await w.click(reader(w).locator(".page-tools .btn").first());
  }),
  screen("knowledge document menu", {}, async (w) => {
    await open(w, "library");
    await w.click(doc(w, "payment-providers"));
    await w.run(0.6);
    await w.click(reader(w).locator(".page-tools button").last());
  }),
  screen("knowledge new", {}, async (w) => {
    await open(w, "library");
    await w.click(at(w, ".library-actions .btn"));
  }),
  screen("knowledge pdf", {}, async (w) => {
    await open(w, "library");
    await w.click(doc(w, "competitors"));
  }),
  screen("knowledge picture", {}, async (w) => {
    await open(w, "library");
    await w.click(doc(w, "checkout-first-idea"));
  }),
  screen("knowledge organize", {}, async (w) => {
    await open(w, "library");
    await choose(w, w.page.locator(".library-actions:visible button").last(), 0);
    await w.run(0.6);
    await w.click(w.page.locator(".candidate:visible").nth(0));
    await w.click(w.page.locator(".candidate:visible").nth(1));
    // down the documents: what can be done with the two stays
    await w.page.mouse.wheel(0, 2000);
  }),
  screen("knowledge moved", {}, async (w) => {
    await open(w, "library");
    await choose(w, w.page.locator(".library-actions:visible button").last(), 0);
    await w.run(0.6);
    await w.click(at(w, ".collection"));
    await w.run(0.3);
    await w.click(at(w, ".collection-item", "rules"));
    await w.run(0.3);
    await w.click(w.page.locator(".candidate:visible").nth(0));
    await w.click(w.page.locator(".batch-move:visible"));
    await w.run(1);
  }),
  screen("viewer over the chat", {}, async (w) => {
    await picture(w);
  }),
  screen("viewer zoomed", {}, async (w) => {
    await picture(w);
    await w.run(0.6);
    for (let i = 0; i < 3; i++) await w.page.keyboard.press("+");
  }),
  screen("viewer of a missing picture", {}, async (w) => {
    await w.page.route(/checkout\.svg/, (route) => route.abort());
    await picture(w);
  }),
];

/** The app's own "reduced" motion setting, for the same movement without travel. */
const still = (w) => w.page.evaluate(() => (document.documentElement.dataset.motion = "reduce"));
/** Two steps in, the second while the first is on its way, a click back to the whole picture. */
async function steps(w) {
  const more = w.page.locator(".viewer-tools .tool").nth(1);
  await w.click(more);
  await w.run(0.5);
  await w.click(more);
  await w.run(0.06);
  await w.click(more);
  await w.run(0.5);
  await w.click(w.page.locator(".viewer-stage img"));
  await w.run(0.5);
}
const inViewer = async (w) => {
  await given(w);
  await picture(w);
  await w.run(0.6);
};
const inOrganize = async (w) => {
  await given(w);
  await open(w, "library");
  await choose(w, w.page.locator(".library-actions:visible button").last(), 0);
  await w.run(0.6);
};
/** The list of folders opens and goes back, one is chosen, two documents go into it; undone halfway, then moved again. */
async function organize(w) {
  await w.click(at(w, ".collection"));
  await w.run(0.4);
  await w.page.keyboard.press("Escape");
  await w.run(0.3);
  await w.click(at(w, ".collection"));
  await w.run(0.3);
  await w.click(at(w, ".collection-item", "rules"));
  await w.run(0.3);
  await w.click(w.page.locator(".candidate:visible").nth(0));
  await w.click(w.page.locator(".candidate:visible").nth(1));
  await w.run(0.3);
  await w.click(w.page.locator(".batch-move:visible"));
  await w.run(0.15);
  await w.click(at(w, ".batch-undo .btn"));
  await w.run(0.6);
}
const moment = (name, seconds, before, go) => [
  { name, seconds, before, go },
  {
    name: `${name}, reduced motion`,
    seconds,
    async before(w) {
      await before(w);
      await still(w);
    },
    go,
  },
];

export const FILES_MOMENTS = [
  ...moment("A picture is zoomed", 4, inViewer, steps),
  ...moment("Documents are moved and put back", 7, inOrganize, organize),
];
