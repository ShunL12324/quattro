// The screens of a project's changes, commits, files and knowledge, and of the viewers, in the states the stand-in
// (standin.js) does not have by itself: much, nothing, still loading, not readable. scenes.mjs takes them in.
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const at = (w, selector, hasText) => w.page.locator(`${selector}:visible`, hasText && { hasText }).first();
const TABS = ["Changes", "Commits", "Files", "Knowledge", "Settings"];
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
/** Where a tab stands: a project without changes has no Changes and no Commits. */
const place = async (w, name) =>
  TABS.indexOf(name) - TABS.length + (await w.page.locator(".panel-tabs:visible [role=tab]").count());
async function panel(w) {
  const toggle = at(w, ".dock-toggle");
  if ((await toggle.getAttribute("aria-expanded")) === "true") return;
  await w.click(toggle);
  await w.run(0.6);
}
async function open(w, name) {
  await panel(w);
  // by place, not by word: the scenes run in Chinese too
  await w.click(w.page.locator(".panel-tabs:visible [role=tab]").nth(await place(w, name)));
  await w.run(0.6);
}

/** In the page: answers of the stand-in are replaced. `state` maps a path's end to "wait", "fail" or an answer. */
function answers({ state }) {
  const before = window.fetch;
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const CODE = `import { useMemo } from "react";

import { money } from "../lib/money";
import type { Basket, Delivery } from "./types";

/** What the customer pays: the goods, the delivery and the discount, each on a line of its own. */
export function OrderTotal({ basket, delivery }: { basket: Basket; delivery: Delivery }) {
  const goods = useMemo(() => basket.lines.reduce((sum, l) => sum + l.price * l.count, 0), [basket.lines]);
  const discount = basket.code ? Math.round(goods * basket.code.part) : 0;
  return (
    <dl className="order-total">
      <dt>Goods</dt>
      <dd>{money(goods)}</dd>
      {discount > 0 && (
        <>
          <dt>Discount</dt>
          <dd>−{money(discount)}</dd>
        </>
      )}
      <dt>Delivery</dt>
      <dd>{delivery.price ? money(delivery.price) : "Free"}</dd>
      <dt>To pay</dt>
      <dd>{money(goods - discount + delivery.price)}</dd>
    </dl>
  );
}
`;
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
  const graph = () => {
    const rows = [
      [
        "Merge branch 'checkout-one-page'",
        "Mei",
        12,
        [1, 2],
        [
          ["head", "main", true],
          ["remote", "origin/main"],
        ],
      ],
      ["Search keeps what was typed when you go back", "Hao", 31, [4]],
      [
        "Address and payment on one page, with the total beside them",
        "Fang",
        44,
        [3],
        [["branch", "q/42-checkout-one-page", false, "Fang"]],
      ],
      ["The total counts the delivery once", "Fang", 95, [5]],
      ["Prices in the list line up", "Xiaoyu", 130, [6]],
      ["Take the two old address forms out", "Fang", 190, [6]],
      ["Merge branch 'refunds'", "Mei", 260, [7, 8], [["tag", "v2.4.0"]]],
      ["Test cards in a file of their own", "Bo", 300, [9]],
      ["A refund goes back the way it was paid", "Dawei", 420, [9], [["branch", "q/39-refunds", false, "Dawei"]]],
      ["Stock is read once a minute, not on every page", "Hao", 800, [10]],
    ];
    const names = ["Mei", "Fang", "Hao", "Xiaoyu", "Bo", "Dawei"];
    const words = [
      "Mail after an order names the parcel",
      "Slow pictures come after the text",
      "Account page in one column",
      "The basket keeps for thirty days",
      "Words of the empty basket",
    ];
    for (let i = rows.length; i < 60; i++)
      rows.push([words[i % 5], names[i % 6], 800 + i * 160, i < 59 ? [i + 1] : []]);
    const sha = (i) => (((i + 11) * 0x9e3779b1) >>> 0).toString(16).padStart(8, "0").repeat(5);
    return {
      root: "C:/work/shop",
      root_name: "shop",
      roots: [],
      head: "main",
      worktrees: [
        ["q/42-checkout-one-page", "Fang", 2],
        ["q/39-refunds", "Dawei", 8],
        ["q/46-search", "Hao", 1],
        ["q/44-names-in-the-basket", "Xiaoyu", 4],
      ].map(([branch, owner, i]) => ({
        path: `C:/work/shop.worktrees/${branch.slice(2)}`,
        branch,
        owner,
        head: sha(i),
      })),
      commits: rows.map(([subject, author, min, parents, refs = []], i) => ({
        sha: sha(i),
        short: sha(i).slice(0, 7),
        parents: parents.map(sha),
        subject,
        author,
        committed_at: ago(min),
        refs: refs.map(([kind, name, head, owner]) => ({ kind, name, ...(head && { head }), ...(owner && { owner }) })),
        is_head: !i,
      })),
      has_more: false,
      next_before: null,
    };
  };
  const entry = (p, dir, size = null) => ({ name: p.split("/").pop(), path: p, dir, size });
  const TREES = {
    "": [
      ...["docs", "server", "src", "tests"].map((n) => entry(n, true)),
      ...["checkout.svg", "opening.mp4", "package.json", "price-list.pdf", "README.md"].map((n) =>
        entry(n, false, 41_200),
      ),
    ],
    src: [entry("src/checkout", true), entry("src/lib", true), entry("src/main.tsx", false, 900)],
    "src/checkout": [
      entry("src/checkout/parts", true),
      entry("src/checkout/OrderTotal.tsx", false, 1100),
      entry("src/checkout/a-very-long-name-for-a-file-that-holds-the-delivery-address-form.tsx", false, 1100),
      entry("src/checkout/types.ts", false, 1100),
    ],
    tests: [],
  };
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
    "/graph": { much: graph(), empty: { ...graph(), head: null, commits: [], worktrees: [] } },
    "/tree": { much: (q) => TREES[q.get("path") ?? ""] ?? [], empty: () => [] },
    "/file": {
      much: (q) =>
        /\.(pdf|mp4|svg)$/.test(q.get("path"))
          ? { path: q.get("path"), size: 2_400_000, text: null }
          : { path: q.get("path"), size: 1100, text: q.get("path").endsWith(".md") ? DOC : CODE },
      packed: (q) => ({ path: q.get("path"), size: 1100, text: `"use strict";\n${PACKED}\nexport { total };\n` }),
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
  "/graph": "much",
  "/tree": "much",
  "/file": "much",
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
  // (its tabs are others: they settle once its changes are read)
  await w.run(1.5);
}
const row = (w, text) => at(w, ".tree-row", text);
const file = (name, state, text) =>
  screen(name, state, async (w) => {
    await open(w, "Files");
    await w.click(row(w, text));
  });
const doc = (w, text) => at(w, ".document", text);
const pages = (w) => at(w, ".detail-page");

export const FILES_SCREENS = [
  screen("changes many files", { "/changes": "many" }, async (w) => {
    await open(w, "Changes");
    if (!(await w.page.locator(".change-row:visible").count())) await w.click(at(w, ".change-head"));
  }),
  screen("changes all committed", { "/changes": "clean" }, async (w) => {
    await elsewhere(w);
    await open(w, "Changes");
  }),
  screen("changes list failed", { "/changes": "fail" }, async (w) => {
    await elsewhere(w);
    await panel(w);
    await w.click(w.page.locator(".panel-tabs:visible [role=tab]").first());
  }),
  screen("changes no git", { "/changes": "none" }, async (w) => {
    await elsewhere(w);
    await open(w, "Changes");
  }),
  screen("changes one file", {}, async (w) => {
    await open(w, "Changes");
    await w.click(at(w, ".change-head"));
    await w.run(0.6);
    await w.click(at(w, ".change-row"));
  }),
  screen("changes large file", { "/changes": "large", "/diff": "large" }, async (w) => {
    await elsewhere(w);
    await open(w, "Changes");
    if (!(await w.page.locator(".change-row:visible").count())) await w.click(at(w, ".change-head"));
    await w.run(0.6);
    await w.click(at(w, ".change-row"));
  }),
  screen("changes long line", { "/diff": "packed" }, async (w) => {
    await open(w, "Commits");
    await w.click(w.page.locator(".graph-row:visible").nth(2));
  }),
  screen("changes side by side", {}, async (w) => {
    await open(w, "Changes");
    await w.click(at(w, ".change-head"));
    await w.run(0.6);
    await w.click(at(w, ".change-row"));
    await w.run(0.6);
    await choose(w, pages(w).locator(".page-tools button").last(), 1);
  }),
  screen("changes of a branch", {}, async (w) => {
    await open(w, "Changes");
    await w.click(at(w, ".change-head"));
    await w.run(0.6);
    await w.click(w.page.locator(".change-row:visible", { hasText: "not yet merged" }).first());
  }),
  screen("changes diff loading", { "/diff": "wait" }, async (w) => {
    await open(w, "Changes");
    await w.click(at(w, ".change-head"));
    await w.run(0.6);
    await w.click(at(w, ".change-row"));
  }),
  screen("changes diff failed", { "/diff": "fail" }, async (w) => {
    await open(w, "Changes");
    await w.click(at(w, ".change-head"));
    await w.run(0.6);
    await w.click(at(w, ".change-row"));
  }),
  screen("commits graph", {}, (w) => open(w, "Commits")),
  screen("commits hover", {}, async (w) => {
    await open(w, "Commits");
    await w.point(w.page.locator(".graph-row:visible").nth(2));
    await w.run(1);
  }),
  screen("commits focus", {}, async (w) => {
    await open(w, "Commits");
    for (let i = 0; i < 9; i++) await w.page.keyboard.press("Tab");
  }),
  screen("commits one open", {}, async (w) => {
    await open(w, "Commits");
    await w.click(w.page.locator(".graph-row:visible").nth(2));
  }),
  screen("commits loading", { "/graph": "wait" }, (w) => open(w, "Commits")),
  screen("commits failed", { "/graph": "fail" }, (w) => open(w, "Commits")),
  screen("commits none", { "/graph": "empty" }, (w) => open(w, "Commits")),
  screen("files tree", {}, async (w) => {
    await open(w, "Files");
    await w.click(row(w, "src"));
    await w.run(0.4);
    await w.click(row(w, "checkout"));
    await w.run(0.4);
    await w.click(row(w, "tests"));
  }),
  screen("files empty folder", { "/tree": "empty" }, (w) => open(w, "Files")),
  screen("files loading", { "/tree": "wait" }, async (w) => {
    await elsewhere(w);
    await open(w, "Files");
  }),
  screen("files failed", { "/tree": "fail" }, async (w) => {
    await elsewhere(w);
    await open(w, "Files");
  }),
  screen("files code", {}, async (w) => {
    await open(w, "Files");
    await w.click(row(w, "src"));
    await w.run(0.4);
    await w.click(row(w, "checkout"));
    await w.run(0.4);
    await w.click(row(w, "OrderTotal"));
  }),
  screen("files long line", { "/file": "packed" }, async (w) => {
    await open(w, "Files");
    await w.click(row(w, "src"));
    await w.run(0.4);
    await w.click(row(w, "checkout"));
    await w.run(0.4);
    await w.click(row(w, "OrderTotal"));
  }),
  file("files document", {}, "README"),
  file("files picture", {}, "checkout.svg"),
  file("files video", {}, "opening.mp4"),
  // as in the app itself: the browser has no way to open a file of this computer, so it shows no button
  screen("files pdf", {}, async (w) => {
    await w.page.addInitScript(() => {
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        invoke: async (cmd) => (cmd === "ensure_daemon" ? { url: "http://127.0.0.1:1", token: "none" } : null),
        transformCallback: () => 1,
      };
    });
    await w.page.reload();
    await w.run(1.2);
    await given(w);
    await open(w, "Files");
    await w.click(row(w, "price-list"));
  }),
  file("files one loading", { "/file": "wait" }, "README"),
  file("files one failed", { "/file": "fail" }, "README"),
  screen("knowledge list", {}, (w) => open(w, "Knowledge")),
  screen("knowledge no match", {}, async (w) => {
    await open(w, "Knowledge");
    await w.click(at(w, ".library-filter input"));
    await w.page.keyboard.type("invoice");
  }),
  screen("knowledge match", {}, async (w) => {
    await open(w, "Knowledge");
    await w.click(at(w, ".library-filter input"));
    await w.page.keyboard.type("ref");
  }),
  screen("knowledge none", { "/library": "empty" }, (w) => open(w, "Knowledge")),
  screen("knowledge loading", { "/library": "wait" }, (w) => open(w, "Knowledge")),
  screen("knowledge failed", { "/library": "fail" }, (w) => open(w, "Knowledge")),
  screen("knowledge document", {}, async (w) => {
    await open(w, "Knowledge");
    await w.click(doc(w, "payment-providers"));
  }),
  screen("knowledge versions", {}, async (w) => {
    await open(w, "Knowledge");
    await w.click(doc(w, "payment-providers"));
    await w.run(0.6);
    await choose(w, pages(w).locator(".page-tools button").last(), 0);
  }),
  screen("knowledge versions failed", { "/library/versions": "fail" }, async (w) => {
    await open(w, "Knowledge");
    await w.click(doc(w, "payment-providers"));
    await w.run(0.6);
    await choose(w, pages(w).locator(".page-tools button").last(), 0);
  }),
  screen("knowledge edit", {}, async (w) => {
    await open(w, "Knowledge");
    await w.click(doc(w, "payment-providers"));
    await w.run(0.6);
    await w.click(pages(w).locator(".page-tools .btn").first());
  }),
  screen("knowledge document menu", {}, async (w) => {
    await open(w, "Knowledge");
    await w.click(doc(w, "payment-providers"));
    await w.run(0.6);
    await w.click(pages(w).locator(".page-tools button").last());
  }),
  screen("knowledge new", {}, async (w) => {
    await open(w, "Knowledge");
    await w.click(at(w, ".library-actions .btn"));
  }),
  screen("knowledge pdf", {}, async (w) => {
    await open(w, "Knowledge");
    await w.click(doc(w, "competitors"));
  }),
  screen("knowledge picture", {}, async (w) => {
    await open(w, "Knowledge");
    await w.click(doc(w, "checkout-first-idea"));
  }),
  screen("knowledge organize", {}, async (w) => {
    await open(w, "Knowledge");
    await choose(w, w.page.locator(".library-actions:visible button").last(), 0);
    await w.run(0.6);
    await w.click(w.page.locator(".candidate:visible").nth(0));
    await w.click(w.page.locator(".candidate:visible").nth(1));
    // down the documents: what can be done with the two stays
    await w.page.mouse.wheel(0, 2000);
  }),
  screen("knowledge moved", {}, async (w) => {
    await open(w, "Knowledge");
    await choose(w, w.page.locator(".library-actions:visible button").last(), 0);
    await w.run(0.6);
    await w.click(at(w, ".collection"));
    await w.run(0.3);
    await w.click(at(w, ".collection-item", "rules"));
    await w.run(0.3);
    await w.click(w.page.locator(".candidate:visible").nth(0));
    await w.click(w.page.locator(".batch-head:visible button").last());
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
/** Folders open, one inside the other, close, and turn round halfway. */
async function folders(w) {
  await w.click(row(w, "src"));
  await w.run(0.5);
  await w.click(row(w, "checkout"));
  await w.run(0.5);
  await w.click(row(w, "src"));
  await w.run(0.5);
  for (let i = 0; i < 3; i++) {
    // by key: the pointer takes longer than the fold
    await w.page.keyboard.press("Enter");
    await w.run(0.1);
  }
  await w.run(0.5);
}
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
const inFiles = async (w) => {
  await given(w);
  await open(w, "Files");
};
const inViewer = async (w) => {
  await given(w);
  await picture(w);
  await w.run(0.6);
};
const inOrganize = async (w) => {
  await given(w);
  await open(w, "Knowledge");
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
  await w.click(w.page.locator(".batch-head:visible button").last());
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
  ...moment("Folders open and close", 6, inFiles, folders),
  ...moment("A picture is zoomed", 4, inViewer, steps),
  ...moment("Documents are moved and put back", 7, inOrganize, organize),
];
