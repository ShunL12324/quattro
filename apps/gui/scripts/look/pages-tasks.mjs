// The tasks and the log of a turn, in every state: for scenes.mjs. Names begin with "tasks", so that
// `--scene tasks` takes them all.

import { taskList } from "./panel.mjs";

const at = (w, selector, hasText) => w.page.locator(`${selector}:visible`, hasText && { hasText }).first();
const row = (w, title) => at(w, ".task-card .task-body", title);

/** In a narrow window the right side is folded away at first. */
async function panel(w) {
  const toggle = at(w, ".dock-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await w.click(toggle);
    await w.run(0.6);
  }
  await taskList(w);
}
/** The stages start folded: the one with this task is opened before the task is. */
async function unfold(w, title) {
  const stages = w.page.locator('.board-stage-title[aria-expanded="false"]:visible');
  while (!(await row(w, title).count()) && (await stages.count())) {
    await w.click(stages.first());
    await w.run(0.4);
  }
}
const open = (title, then) => async (w) => {
  await panel(w);
  await unfold(w, title);
  await w.click(row(w, title));
  await w.run(0.6);
  await then?.(w);
};
/** Changes made-up tasks, as an event from the service would. */
const change = (w, id, more) => w.page.evaluate(([i, m]) => window.look.card(i, m), [id, more]);
/** Something open on a task: what its member handed in, asks, or is stuck on. */
const left = (kind, by, text) => ({ open: { kind, by, message: 1, at: "2026-01-15T09:52:00Z", text } });
const PROBLEM = left("problem", "Rui", "The drawing needs the new brand colours, and nobody has decided them yet.");
/** Answers requests whose path matches with `body`, never ("wait"), or with an error. */
const answer = (w, path, body, status = 200) =>
  w.page.evaluate(
    ([p, b, s]) => {
      const load = window.fetch;
      window.fetch = (input, init) => {
        const url = String(input.url ?? input);
        if (!new RegExp(p).test(url)) return load(input, init);
        if (b === "wait") return new Promise(() => {});
        return Promise.resolve(
          new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } }),
        );
      };
    },
    [path, body, status],
  );
/** Two tasks are handed in after what the boss has read; one of them is accepted by now. */
async function results(w) {
  await panel(w);
  const came = (by, message, text) => ({ text, message, by, at: `2026-01-15T09:${message - 100_000}:00Z` });
  const text = "Answers come in 80 ms, with the same results for names with accents, also on a slow phone.";
  await change(w, 46, { ...left("finished", "Hao", text), result: came("Hao", 100_052, text) });
  await change(w, 42, { status: "done", result: came("Mei", 100_048, "The three steps are on one page.") });
  await w.run(0.6);
}
const menu = async (w, id) => {
  await w.click(at(w, ".task-card.is-open > .task-line > .tool"));
  await w.run(0.4);
  if (id) await w.click(w.page.locator(`[role=menu]:popover-open [data-action-id=${id}]`));
  await w.run(0.5);
};

const use = (id, name, input) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id, name, input }] },
});
const result = (id, content, is_error = false) => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] },
});
const says = (text) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const LOG =
  [
    says("I start with the form: the three steps become three sections on one page."),
    use("1", "Read", { file_path: "src/checkout/CheckoutForm.tsx" }),
    use("2", "Read", { file_path: "src/checkout/steps.ts" }),
    use("3", "Bash", { command: "rg -n 'AddressStep|DeliveryStep|PaymentStep' src tests" }),
    result("3", "src/checkout/CheckoutForm.tsx:18\nsrc/checkout/CheckoutForm.tsx:19\ntests/checkout.spec.ts:42"),
    use("4", "Edit", { file_path: "src/checkout/CheckoutForm.tsx" }),
    use("5", "Write", { file_path: "src/checkout/CheckoutSection.tsx" }),
    use("6", "Bash", { command: "pnpm test checkout" }),
    result(
      "6",
      "FAIL tests/checkout.spec.ts\n  × keeps the names of the fields\n    expected 'postal_code', got 'zip'\n\n 1 failed, 11 passed",
      true,
    ),
    says(
      "One field was renamed by mistake. The server reads `postal_code`, so I put the old name back and run the tests again.",
    ),
    use("7", "Edit", { file_path: "src/checkout/CheckoutSection.tsx" }),
    use("8", "Bash", { command: "pnpm test checkout" }),
    result("8", "PASS tests/checkout.spec.ts\n 12 passed"),
    use("9", "Bash", { command: "quattro say 'The page is ready to look at.'" }),
  ]
    .map((line) => JSON.stringify(line))
    .join("\n") + "\n";
const log = (body, then) => async (w) => {
  await answer(w, "/runs/\\d+/log", body);
  const compactMore = w.page.locator(".failure-report .failure-actions button[aria-haspopup='menu']:visible");
  if (await compactMore.count()) {
    await w.click(compactMore.first());
    await w.click(w.page.locator("[role='menuitem']:visible", { hasText: /Open log|打开日志/ }).first());
  } else {
    const quiet = w.page.locator(".failure-report.failure-quiet .failure-line:visible");
    if (await quiet.count()) await w.click(quiet.first());
    await w.click(
      w.page.locator(".failure-report .failure-record .btn:visible", { hasText: /Open log|打开日志/ }).first(),
    );
  }
  await w.run(1);
  await then?.(w);
};

export const TASK_SCREENS = [
  { name: "tasks board", go: panel },
  {
    name: "tasks board states",
    async go(w) {
      await panel(w);
      await change(w, 42, left("finished", "Mei", "The three steps are on one page."));
      await change(w, 43, left("question", "Jun", "Which cards does the test bank decline?"));
      await change(w, 46, left("sent_back", "Lin", "Results differ for names with accents."));
      await change(w, 47, PROBLEM);
    },
  },
  { name: "tasks new results", go: results },
  {
    name: "tasks new results headquarters",
    async go(w) {
      await results(w);
      await w.click(at(w, ".hq-card"));
      await w.run(0.5);
      await panel(w);
      await w.run(0.4);
    },
  },
  {
    name: "tasks page handed in",
    async go(w) {
      const text = "Answers come in 80 ms, with the same results.";
      const at = "2026-01-15T09:52:00Z";
      await change(w, 46, { ...left("finished", "Hao", text), result: { text, message: 1, by: "Hao", at } });
      await open("Search answers before")(w);
    },
  },
  {
    name: "tasks board blocked headquarters",
    async go(w) {
      await panel(w);
      await change(w, 47, PROBLEM);
      await w.click(at(w, ".hq-card"));
      await w.run(0.5);
      await panel(w);
      await w.run(0.4);
    },
  },
  {
    name: "tasks board headquarters",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".hq-card"));
      await w.run(0.5);
      await panel(w);
      await w.run(0.4);
    },
  },
  {
    name: "tasks board hover",
    async go(w) {
      await panel(w);
      await w.point(row(w, "A drawing for the empty cart"));
    },
  },
  {
    name: "tasks board focus",
    async go(w) {
      await panel(w);
      await row(w, "Checkout on one page").focus();
      await w.page.keyboard.press("Tab");
    },
  },
  {
    name: "tasks board answer",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".task-line .chat-link"));
    },
  },
  {
    name: "tasks board menu",
    async go(w) {
      await panel(w);
      await w.click(row(w, "A drawing for the empty cart"), { button: "right" });
    },
  },
  {
    name: "tasks board rename",
    async go(w) {
      await panel(w);
      await row(w, "A drawing for the empty cart").focus();
      await w.page.keyboard.press("F2");
    },
  },
  {
    name: "tasks board none",
    async go(w) {
      await w.click(at(w, ".rail button", "Garden planner"));
      await w.run(0.6);
      await panel(w);
    },
  },
  {
    name: "tasks board all done",
    async go(w) {
      await panel(w);
      for (const id of [42, 43, 45, 50, 41, 46, 47, 48, 49, 51]) await change(w, id, { status: "done", flags: [] });
    },
  },
  { name: "tasks page parent", go: open("Checkout on one page") },
  {
    name: "tasks page unfolded",
    go: open("Checkout on one page", async (w) => {
      await w.click(at(w, ".fold-toggle"));
      await w.run(0.5);
      const count = await w.page.locator(".task-card.is-open .quiet-line:visible").count();
      for (let i = 0; i < count; i++) {
        await w.click(w.page.locator(".task-card.is-open .quiet-line:visible").nth(i));
        await w.run(0.4);
      }
    }),
  },
  {
    name: "tasks page end",
    go: open("Checkout on one page", async (w) => {
      await w.click(w.page.locator(".task-card.is-open .quiet-line:visible").last());
      await w.run(0.6);
      await w.page.locator(".task-card.is-open .quiet-line:visible").last().scrollIntoViewIfNeeded();
      await w.page.mouse.wheel(0, 2000);
    }),
  },
  { name: "tasks page text", go: open("Search answers before") },
  { name: "tasks page no text", go: open("A drawing for the empty cart") },
  {
    name: "tasks page needs you",
    go: open("Refunds from the order page", (w) => w.point(at(w, ".task-card.is-open .task-open-meta"))),
  },
  { name: "tasks page blocked", go: open("Send order mails again") },
  {
    name: "tasks page problem",
    async go(w) {
      await panel(w);
      await change(w, 47, PROBLEM);
      await open("A drawing for the empty cart")(w);
    },
  },
  {
    name: "tasks page outcome",
    async go(w) {
      await panel(w);
      await change(w, 46, {
        outcome:
          "Customers on mobile and desktop get ranked search results in under 80 ms across 50,000 products while typing, older in-flight queries cancel cleanly so results never jump backwards, and keyboard navigation stays intact after every keystroke.",
        checkpoints: [
          { text: "Build prefix index in `search/index.ts`", done: true, at: "2026-01-15T09:12:00Z" },
          { text: "Cancel older requests when the customer keeps typing", done: true, at: null },
          { text: "Measure p95 latency across 50k items with @jun", done: false, at: null },
        ],
        body: [
          "**Outcome:** Customers on mobile and desktop get ranked search results in under 80 ms across 50,000 products while typing, older in-flight queries cancel cleanly so results never jump backwards, and keyboard navigation stays intact after every keystroke.",
          "",
          "- [x] Build prefix index in `search/index.ts`",
          "- [x] Cancel older requests when the customer keeps typing",
          "- [ ] Measure p95 latency across 50k items with @jun",
          "",
          "Keep the current ranking order and keyboard navigation unchanged.",
        ].join("\n"),
      });
      await open("Search answers before")(w);
    },
  },
  {
    name: "tasks page result",
    async go(w) {
      await panel(w);
      await change(w, 46, {
        status: "done",
        flags: [],
        outcome: "Search answers in under 80 ms on 50,000 products without dropping keystrokes.",
        checkpoints: [
          { text: "Build prefix index in `search/index.ts`", done: true, at: "2026-01-15T09:12:00Z" },
          { text: "Cancel older requests when the customer keeps typing", done: true, at: null },
          { text: "Measure p95 latency across 50k items with @jun", done: true, at: "2026-01-15T09:48:00Z" },
        ],
        result: {
          text: "Prefix index and request cancellation are merged; p95 dropped from 420 ms to 34 ms on 50k items.",
          message: 1,
          by: "Lin",
          at: "2026-01-15T09:56:00Z",
        },
        body: [
          "Outcome: Search answers in under 80 ms on 50,000 products without dropping keystrokes.",
          "- [x] Build prefix index in `search/index.ts`",
          "- [x] Cancel older requests when the customer keeps typing",
          "- [x] Measure p95 latency across 50k items with @jun",
        ].join("\n"),
      });
      await w.click(at(w, ".task-tab .quiet-line"));
      await w.run(0.6);
      await w.click(at(w, ".task-rest .task-card .task-body", "Search answers before"));
      await w.run(0.6);
    },
  },
  { name: "tasks page unassigned", go: open("Weekly numbers for the shop owner") },
  {
    name: "tasks page subtask",
    go: open("Checkout on one page", (w) => w.click(at(w, ".subtask-sec .task-body", "Put address, delivery"))),
  },
  {
    name: "tasks page waits",
    go: open("Checkout on one page", (w) => w.click(at(w, ".subtask-sec .task-body", "Pictures of every step"))),
  },
  {
    name: "tasks page finished",
    go: open("Checkout on one page", async (w) => {
      await w.click(at(w, ".subtask-sec .quiet-line"));
      await w.run(0.6);
      await w.click(at(w, ".subtask-sec .task-body", "Keep what was typed"));
    }),
  },
  { name: "tasks page menu", go: open("Refunds from the order page", (w) => menu(w)) },
  { name: "tasks page edit", go: open("Checkout on one page", (w) => menu(w, "edit")) },
  {
    name: "tasks page edit error",
    go: open("Search answers before", async (w) => {
      await menu(w, "edit");
      await w.page.locator(".task-editor input").fill("");
      await w.page.keyboard.press("Enter");
    }),
  },
  {
    name: "tasks page overtaken",
    go: open("Search answers before", async (w) => {
      await menu(w, "edit");
      await w.page.locator(".task-editor textarea").fill("Bring it under 80 ms.");
      await change(w, 46, { body: "Bring it under 50 ms." });
    }),
  },
  {
    name: "tasks page body waits",
    async go(w) {
      await w.page.evaluate(() => {
        const load = window.fetch;
        window.fetch = async (input, init) => {
          const url = String(input.url ?? input);
          if (/\/cards\/46$/.test(url)) return new Promise(() => {});
          const res = await load(input, init);
          if (/\/groups\/2\/(state|cards)(\?|$)/.test(url)) {
            const data = await res.clone().json();
            const list = Array.isArray(data) ? data : data.cards;
            const c = list?.find?.((x) => x.id === 46);
            if (c) Object.assign(c, { body: "", body_left_out: true });
            return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
          }
          return res;
        };
      });
      await w.click(at(w, ".hq-card"));
      await w.run(0.4);
      await w.click(at(w, ".thread-pane .thread-row", "Checkout on one page"));
      await w.run(0.5);
      await open("Search answers before")(w);
      await w.run(0.5);
    },
  },
  {
    name: "tasks page body failed",
    async go(w) {
      await w.page.evaluate(() => {
        const load = window.fetch;
        window.fetch = async (input, init) => {
          const url = String(input.url ?? input);
          if (/\/cards\/46$/.test(url)) {
            return new Response(JSON.stringify({ error: "connection lost" }), {
              status: 500,
              headers: { "content-type": "application/json" },
            });
          }
          const res = await load(input, init);
          if (/\/groups\/2\/(state|cards)(\?|$)/.test(url)) {
            const data = await res.clone().json();
            const list = Array.isArray(data) ? data : data.cards;
            const c = list?.find?.((x) => x.id === 46);
            if (c) Object.assign(c, { body: "", body_left_out: true });
            return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
          }
          return res;
        };
      });
      await w.click(at(w, ".hq-card"));
      await w.run(0.4);
      await w.click(at(w, ".thread-pane .thread-row", "Checkout on one page"));
      await w.run(0.5);
      await open("Search answers before")(w);
      await w.run(0.4);
    },
  },
  {
    name: "tasks new",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".tasks-new"));
    },
  },
  {
    name: "tasks new error",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".tasks-new"));
      await w.run(0.5);
      await w.click(w.page.locator("dialog[open] .btn.primary"));
    },
  },
  {
    name: "tasks new filled",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".tasks-new"));
      await w.run(0.5);
      await w.page.locator("dialog[open] input").first().fill("Show the delivery day before the customer pays");
      await w.page
        .locator("dialog[open] textarea")
        .fill("Under the total, in one line.\n\n- The earliest day we can deliver\n- Changes with the address");
    },
  },
  {
    name: "tasks finished",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".task-tab .quiet-line"));
    },
  },
  {
    // (the search stands over a list longer than it takes to see it all: with --quiet; else the list is shown as it is)
    name: "tasks finished none",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".task-tab .quiet-line"));
      await w.run(0.6);
      const find = w.page.locator(".task-rest input");
      if (await find.count()) await find.first().fill("passport");
    },
  },
  {
    name: "tasks dropped",
    async go(w) {
      await panel(w);
      await w.click(w.page.locator(".task-tab .quiet-line").last());
      await w.run(0.6);
      await w.page.locator(".tasks-tab .task-card .task-body").last().click();
    },
  },
  { name: "tasks log", go: log({ text: LOG, before: 0, end: LOG.length }) },
  {
    name: "tasks log output",
    go: log({ text: LOG, before: 90_000, end: 90_000 + LOG.length }, async (w) => {
      await w.page.locator(".runlog-body details:not([open]) > summary").first().click();
      await w.run(0.4);
      await w.page.locator(".runlog-step.is-failed").first().scrollIntoViewIfNeeded();
    }),
  },
  {
    name: "tasks log raw",
    go: log({ text: LOG, before: 0, end: LOG.length }, (w) => w.click(at(w, ".runlog-bar button"))),
  },
  { name: "tasks log empty", go: log({ text: "", before: 0, end: 0 }) },
  { name: "tasks log loading", go: log("wait") },
];

export const TASK_MOMENTS = [
  {
    name: "tasks fold description",
    seconds: 4.5,
    async before(w) {
      await open("Checkout on one page")(w);
    },
    async go(w) {
      const toggle = at(w, ".fold-toggle");
      await w.click(toggle);
      await w.run(0.08);
      await w.click(toggle);
      await w.run(0.5);
      await w.click(toggle);
      await w.run(0.6);
      await w.click(toggle);
    },
  },
  {
    name: "tasks page subtasks fold",
    seconds: 6,
    async before(w) {
      await panel(w);
    },
    async go(w) {
      await w.click(row(w, "Checkout on one page"));
      await w.run(0.6);
      const line = at(w, ".subtask-sec .quiet-line");
      await w.click(line);
      await w.run(0.08);
      await w.click(line);
      await w.run(0.4);
      await w.click(line);
    },
  },
  {
    name: "tasks log step fold",
    seconds: 4,
    async before(w) {
      await log({ text: LOG, before: 0, end: LOG.length })(w);
    },
    async go(w) {
      const summary = w.page.locator(".runlog-body details").first().locator("> summary");
      await w.click(summary);
      await w.run(0.08);
      await w.click(summary);
      await w.run(0.4);
      await w.click(summary);
      await w.run(0.5);
      await w.click(at(w, ".runlog-bar button"));
    },
  },
];
