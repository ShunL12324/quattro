// The map of a thread's tasks and the log of a turn, in every state: for scenes.mjs. Names begin with "tasks", so that
// `--scene tasks` takes them all.

import { openPanel } from "./panel.mjs";

const at = (w, selector, hasText) => w.page.locator(`${selector}:visible`, hasText && { hasText }).first();
/** The card of a task on the map. */
const card = (w, id) => at(w, `.gm-card:has([data-node="${id}"])`);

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
/** Another thread of the made-up project. */
const thread = (title) => (w) => w.click(at(w, ".thread-pane .thread-row", title));
/** One member has two tasks that wait for the boss, and the service does not say which question belongs to which. */
const twoQuestions = async (w) => {
  const prompt = "Which picture do we show in an empty cart?";
  const options = [
    { id: "A", label: "A basket with a leaf" },
    { id: "B", label: "An open box" },
  ];
  await w.page.evaluate(
    ([text, ask]) => void window.look.tell("Xiaoyu", text, { kind: "ask", mentions: ["boss"], ask }),
    [prompt, { prompt, options, recommended: "A" }],
  );
  await change(w, 47, {
    assignee: "Xiaoyu",
    flags: ["needs"],
    updated_at: await w.page.evaluate(() => new Date().toISOString()),
  });
  await openPanel(w);
};
/** The click on one of the two, with both questions far back in a low window. */
const questionOf = (id) => async (w) => {
  await w.page.setViewportSize({ width: 1280, height: 700 });
  await twoQuestions(w);
  const said = Array.from({ length: 30 }, (_, i) => `${i + 1}. ${PARTS[i % PARTS.length]}`).join("\n");
  await w.page.evaluate((text) => void window.look.tell("Bo", text), said);
  await w.run(1);
  // (at its left end: the panel may cut the card off on the right)
  await card(w, id)
    .locator(".gm-title")
    .click({ position: { x: 6, y: 8 } });
  await w.run(2);
};
const PARTS = [
  "Read how the old form keeps its data",
  "One page with three sections",
  "The address is filled in by itself",
  "The delivery day can be chosen",
  "Cards and bank transfer work",
  "Mistakes show beside their field",
  "The sum is always in sight",
  "The form keeps what was typed",
  "The button says what it costs",
  "The address on a small phone",
  "The keyboard reaches every field",
  "The reader for the blind says every step",
  "The old pages lead to the new one",
  "The help page shows the new form",
];
const steps = (done, all, now) =>
  Array.from({ length: all }, (_, i) => ({
    text: i === done ? now : PARTS[i % PARTS.length],
    done: i < done,
    at: i < done ? "2026-01-15T09:12:00Z" : null,
  }));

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
  { name: "tasks map", go: openPanel },
  {
    name: "tasks map states",
    async go(w) {
      await openPanel(w);
      await change(w, 42, left("finished", "Mei", "The three steps are on one page."));
      await change(w, 43, left("question", "Jun", "Which cards does the test bank decline?"));
      await change(w, 46, left("sent_back", "Lin", "Results differ for names with accents."));
      await change(w, 47, PROBLEM);
      await change(w, 50, { checkpoints: steps(9, 14, "The address on a small phone") });
    },
  },
  {
    name: "tasks map all done",
    async go(w) {
      await openPanel(w);
      for (const id of [42, 43, 45, 50, 41, 46, 47, 48, 49, 51]) await change(w, id, { status: "done", flags: [] });
    },
  },
  {
    name: "tasks map task clicked",
    async go(w) {
      await openPanel(w);
      await w.click(card(w, 48).locator(".gm-title"));
      await w.run(1);
    },
  },
  { name: "tasks map two questions", go: twoQuestions },
  { name: "tasks map two questions older clicked", go: questionOf(48) },
  { name: "tasks map two questions newer clicked", go: questionOf(47) },
  {
    name: "tasks map narrow",
    async go(w) {
      await w.page.setViewportSize({ width: 1100, height: 760 });
      await w.run(0.5);
      await openPanel(w);
    },
  },
  {
    name: "tasks none in main",
    async go(w) {
      await w.click(at(w, ".hq-card"));
      await openPanel(w);
    },
  },
  {
    name: "tasks none in thread",
    async go(w) {
      await thread("Search feels slow")(w);
      await openPanel(w);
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
