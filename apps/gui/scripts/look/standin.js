// A stand-in for the daemon, run in the page before the app (shoot.mjs): a made-up web shop with twelve members.
// Every request of the app ends here, and the same moves give the same pictures each time.
(() => {
  const now = Date.now();
  const ago = (min) => new Date(now - min * 60_000).toISOString();
  const MAIN = 1;
  const OPEN = 2;
  const seat = (id, name, engine, role, status = "idle", action = null, waiting = null) => ({
    id,
    group_id: MAIN,
    name,
    figure: name.toLowerCase(),
    role: `${role} work for the web shop`,
    title: role === "Lead" ? "" : role,
    engine,
    model: null,
    effort: null,
    instructions: "",
    is_lead: name === "Lin",
    session_id: null,
    status,
    activity: status === "error" ? "agy session/new: Authentication required" : "",
    action,
    waiting,
    cursor: 0,
    created_at: ago(60 * 24 * 9),
    last_turn_at: status === "error" ? ago(18) : null,
    tokens_total: 1_000_000 + id * 734_000,
  });
  const on = (kind, target, min) => ({ kind, target, since: ago(min) });
  const wait = (kind, what, card, min) => ({
    kind,
    what,
    since: ago(min),
    until: null,
    wakeup: null,
    card,
    pid: null,
  });

  const TEAM = [
    seat(1, "Lin", "claude", "Lead", "working", on("read", "docs/checkout-plan.md", 0)),
    seat(2, "Mei", "claude", "Frontend", "working", on("edit", "src/checkout/CheckoutForm.tsx", 2)),
    seat(3, "Jun", "codex", "Testing", "working", on("run", "pnpm test checkout", 7)),
    seat(
      4,
      "Yan",
      "codex",
      "Review",
      "idle",
      null,
      wait("card", "Put address, delivery and payment on one page", 42, 14),
    ),
    seat(5, "Hao", "claude", "Backend", "working", on("run", "node bench/search.mjs", 26)),
    seat(
      6,
      "Xiaoyu",
      "claude",
      "Payments",
      "idle",
      null,
      wait(
        "boss",
        "Who pays the fee when an order is refunded? The shop can carry it, or it comes off what the customer gets back.",
        48,
        6,
      ),
    ),
    seat(7, "Rui", "claude", "Design", "working", on("write", "src/cart/EmptyCart.tsx", 1)),
    seat(8, "Dawei", "agy", "Mail", "error"),
    seat(9, "Fang", "codex", "Interface"),
    seat(10, "Bo", "claude", "Phones", "working", on("web", "localhost:5173/checkout", 3)),
    seat(11, "Chen", "agy", "Languages"),
    seat(12, "Tao", "agy", "Docs"),
  ];
  // (the others keep the engine's default)
  const SET = { Lin: ["large", "high"], Mei: ["small", "high"], Xiaoyu: ["large", "low"] };
  for (const m of TEAM) if (SET[m.name]) [m.model, m.effort] = SET[m.name];
  // (a small team, or a large one with more threads: `--members 3`, `--members 40`)
  const size = window.lookMembers ?? TEAM.length;
  // (these three are part of what is told below)
  if (size < TEAM.length) TEAM.splice(0, 12, ...TEAM.filter((m) => ["Lin", "Xiaoyu", "Dawei"].includes(m.name)));
  const MORE = "Ada Ben Cleo Dan Elif Finn Gita Hugo Ines Jonas Kira Leo Mona Nils Olga Pia Quin Ravi Sara Tim Uma Vera"
    .concat(" Wim Xenia Yusuf Zoe Aron Bea Carl Dina Emil Fay")
    .split(" ")
    .slice(0, Math.max(0, size - TEAM.length));
  for (const [i, name] of MORE.entries()) {
    const [engine, does] = [["claude", "codex", "agy"][i % 3], on(["edit", "run", "read"][i % 3], "src/shop.ts", i)];
    TEAM.push(seat(13 + i, name, engine, "Shop", i % 5 < 3 ? "working" : "idle", i % 5 < 3 ? does : null));
  }
  // (a calm hour: one at work, one asks the boss, the others rest: `--quiet`)
  if (window.lookQuiet)
    for (const m of TEAM)
      if (!["Mei", "Xiaoyu"].includes(m.name)) Object.assign(m, { status: "idle", action: null, waiting: null });
  const STARTED = { Lin: 2, Mei: 23, Jun: 8, Hao: 41, Rui: 12, Bo: 5 };
  const RECENT = {
    Lin: [
      ["read", "src/checkout/steps.ts"],
      ["search", "refund fee"],
      ["read", "docs/checkout-plan.md"],
    ],
    Mei: [
      ["read", "src/checkout/AddressStep.tsx"],
      ["read", "src/checkout/DeliveryStep.tsx"],
      ["edit", "src/checkout/CheckoutForm.tsx"],
      ["run", "pnpm tsc --noEmit"],
      ["edit", "src/checkout/CheckoutForm.tsx"],
    ],
    Jun: [
      ["write", "tests/checkout/declined.test.ts"],
      ["run", "pnpm test checkout"],
    ],
    Hao: [
      ["run", "node bench/search.mjs"],
      ["read", "server/search/rank.ts"],
      ["edit", "server/search/index.ts"],
    ],
    Rui: [
      ["read", "src/cart/Cart.tsx"],
      ["write", "src/cart/EmptyCart.tsx"],
    ],
    Bo: [
      ["web", "localhost:5173/cart"],
      ["web", "localhost:5173/checkout"],
    ],
  };
  let run = 100;
  const runs = TEAM.flatMap((m) => {
    const base = { group_id: OPEN, member_id: m.id, member: m.name, engine: m.engine, log_path: "", files: [] };
    const on = STARTED[m.name];
    const steps = RECENT[m.name] ?? [];
    const done = [m.name === "Dawei" ? 18 : 32, 95, 260].map((min, i) => ({
      ...base,
      id: run++,
      started_at: ago(min + on * 1.5 + 14 + i * 3 || min + 16),
      ended_at: ago(min + (on || 0)),
      status: m.name === "Dawei" && i === 0 ? "failed" : "ok",
      error: m.name === "Dawei" && i === 0 ? "agy session/new: Authentication required" : null,
      steps: 18 + i * 11 + m.id,
      files:
        i === 0
          ? [
              ...new Set(
                steps
                  .filter((s) => s[0] === "edit" || s[0] === "write")
                  .map((s) => s[1])
                  .concat(m.name === "Lin" ? ["docs/checkout-plan.md", "src/checkout/CheckoutForm.tsx"] : []),
              ),
            ]
          : [],
      recent: i === 0 && steps.length ? steps.map(([kind, target]) => ({ kind, target })) : undefined,
      tokens: { input: 21_000, cache_read: 310_000 + i * 90_000, cache_write: 14_000, output: 9_400 },
      context: { used: 84_000 + m.id * 3000, size: 200_000 },
      card_id: null,
    }));
    if (on === undefined) return done;
    return [
      {
        ...base,
        id: run++,
        started_at: ago(on),
        ended_at: null,
        status: "running",
        error: null,
        steps: Math.round(on * 1.8 + 3),
        files: [...new Set(steps.filter((s) => s[0] === "edit" || s[0] === "write").map((s) => s[1]))],
        tokens: {
          input: 12_000 + on * 700,
          cache_read: 240_000 + on * 9000,
          cache_write: 11_000,
          output: 3_000 + on * 220,
        },
        context: { used: 61_000 + on * 1700, size: 200_000 },
        card_id: null,
        recent: steps.map(([kind, target]) => ({ kind, target })),
      },
      ...done,
    ];
  });

  const LONG = `Today a customer goes through **four pages** to pay. One in three leaves on the second. Everything should fit on one page that still reads well on a phone.

### What it should do
- Address, delivery and payment under each other, each closed to one line once it is filled in
- The total stays in view while scrolling
- A declined card says what to do next, and nothing typed is lost

### Done when
1. An order goes through from start to end on a small phone and on a desktop
2. The tests for declined cards pass
3. A picture of every step, before and after, is in the thread

### Leave alone
The account pages, the mails, and how prices are worked out.`;

  const card = (id, title, status, assignee, updated, more = {}) => ({
    id,
    group_id: OPEN,
    title,
    body: "",
    status,
    flags: [],
    assignee,
    created_by: "Lin",
    created_at: ago(updated + 90),
    updated_at: ago(updated),
    usage: { input: 60_000, cache_read: 1_900_000, cache_write: 80_000, output: 31_000, runs: 3 },
    ...more,
  });
  const cards = [
    card(41, "Checkout on one page", "doing", "Lin", 4, { body: LONG, children: [42, 43, 44, 45, 50, 52] }),
    card(42, "Put address, delivery and payment on one page", "doing", "Mei", 5, {
      parent: 41,
      unblocks: [45],
      body: "Fold the three steps into `CheckoutForm.tsx`. A step that is filled in closes to one line with an Edit button.\n\nKeep the names of the fields: the server reads them.",
    }),
    card(43, "Tests for declined and expired cards", "doing", "Jun", 8, { parent: 41 }),
    card(44, "Keep what was typed when the page is reloaded", "done", "Fang", 26, { parent: 41 }),
    card(45, "Pictures of every step, before and after, on a phone and on a desktop", "todo", null, 80, {
      parent: 41,
      after: [42],
      waiting_on: [42],
    }),
    card(50, "Go through the whole checkout on a small phone", "doing", "Bo", 5, { parent: 41 }),
    card(52, "Let the customer pay in three parts", "done", "Mei", 40, {
      parent: 41,
      dropped: "The payment provider does not offer it in the Netherlands.",
    }),
    card(46, "Search answers before the customer stops typing", "doing", "Hao", 9, {
      body: "Search takes 640 ms at the 95th percentile. Bring it under 100 ms with the same results.",
    }),
    card(47, "A drawing for the empty cart", "doing", "Rui", 12),
    card(48, "Refunds from the order page", "doing", "Xiaoyu", 6, { flags: ["needs"] }),
    card(49, "Send order mails again after the mail server was away", "doing", "Dawei", 32, { flags: ["blocked"] }),
    card(51, "Weekly numbers for the shop owner in one mail", "todo", null, 200),
    card(53, "A second menu for small phones", "done", "Rui", 63, {
      dropped: "The one menu now fits on small phones as well, so a second one would only be more to keep in order.",
    }),
    card(40, "Prices with and without tax in the cart", "done", "Hao", 51),
    card(39, "Dutch and German texts for the cart", "done", "Chen", 74),
    card(38, "Help page: change or cancel an order", "done", "Tao", 118),
    card(37, "Buttons in the cart are large enough for a thumb", "done", "Fang", 190),
  ];
  // (and what a project has finished after some weeks)
  if (window.lookQuiet) {
    const DONE = [
      "Delivery days on the product page",
      "The menu closes with Escape",
      "Order numbers in every mail",
      "A clear message when a card is declined",
      "Search finds names with accents",
      "Invoices as PDF",
      "Pictures of products load at the right size",
      "One address book for all orders",
      "The cart keeps its content for 30 days",
      "Opening hours on the contact page",
    ];
    const who = ["Mei", "Jun", "Hao", "Rui", "Bo", "Fang", "Yan"];
    for (let i = 0; i < 118; i++)
      cards.push(card(400 - i, DONE[(i * 7) % 10], "done", who[(i * 3) % 7], 300 + i * i * 6));
  }

  const DIFF = `diff --git a/src/checkout/CheckoutForm.tsx b/src/checkout/CheckoutForm.tsx
index 81c0f4a..5d11e90 100644
--- a/src/checkout/CheckoutForm.tsx
+++ b/src/checkout/CheckoutForm.tsx
@@ -12,18 +12,31 @@ import { useOrder } from "./useOrder";
 
 export function CheckoutForm({ cart }: { cart: Cart }) {
   const order = useOrder(cart);
-  const [step, setStep] = useState<"address" | "delivery" | "payment">("address");
+  const [open, setOpen] = useState<Section>("address");
+  const next = (done: Section) => setOpen(SECTIONS[SECTIONS.indexOf(done) + 1] ?? "payment");
 
   return (
-    <form onSubmit={order.submit}>
-      {step === "address" && <AddressStep onNext={() => setStep("delivery")} />}
-      {step === "delivery" && <DeliveryStep onNext={() => setStep("payment")} />}
-      {step === "payment" && <PaymentStep />}
+    <form className="checkout" onSubmit={order.submit}>
+      {SECTIONS.map((name) => (
+        <CheckoutSection
+          key={name}
+          name={name}
+          open={open === name}
+          summary={order.summary(name)}
+          onEdit={() => setOpen(name)}
+          onDone={() => next(name)}
+        />
+      ))}
+      <OrderTotal cart={cart} busy={order.sending} />
     </form>
   );
 }
@@ -48,6 +61,11 @@ function OrderTotal({ cart, busy }: { cart: Cart; busy: boolean }) {
   return (
     <footer className="order-total">
       <span>{money(cart.total)}</span>
+      {cart.declined && (
+        <p role="alert">
+          Your bank said no to this card. Try another one; everything you typed is still here.
+        </p>
+      )}
       <button disabled={busy}>Pay</button>
     </footer>
   );
`;
  const commit = (sha, subject, min) => ({ sha, subject, when: "", committed_at: ago(min) });
  const roots = [
    { path: "~/shop", name: "shop", kind: "repo", branch: "main", base: null, files: [], ahead: [], recent: [] },
    {
      path: "~/shop.worktrees/42-one-page",
      card: 42,
      thread: OPEN,
      shared: [{ path: "src/checkout/AddressStep.tsx", threads: [4] }],
      name: "shop",
      kind: "worktree",
      branch: "42-one-page",
      base: "main",
      files: [
        { path: "src/checkout/CheckoutForm.tsx", status: "M", added: 24, removed: 5 },
        { path: "src/checkout/CheckoutSection.tsx", status: "A", added: 86, removed: 0 },
        { path: "src/checkout/AddressStep.tsx", status: "M", added: 12, removed: 31 },
        { path: "src/checkout/steps.ts", status: "D", added: 0, removed: 44 },
      ],
      ahead: [commit("5d11e90", "Checkout: sections close to one line once filled in", 18)],
      recent: [],
    },
    {
      path: "~/shop.worktrees/46-fast-search",
      card: 46,
      thread: OPEN,
      name: "shop",
      kind: "worktree",
      branch: "46-fast-search",
      base: "main",
      files: [
        { path: "server/search/index.ts", status: "M", added: 61, removed: 27 },
        { path: "bench/search.mjs", status: "A", added: 40, removed: 0 },
      ],
      ahead: [],
      recent: [],
    },
    // As a real project looks after some weeks: one more at work, finished ones not merged yet, and clean ones.
    ...[
      [43, "43-card-tests", [{ path: "tests/declined.spec.ts", status: "A", added: 118, removed: 0 }], 0],
      [44, "44-keep-typed", [], 2],
      [40, "40-prices-with-tax", [], 6],
      [39, "39-cart-texts", [], 1],
      [38, "38-help-page", [], 0],
      [37, "37-larger-buttons", [], 0],
    ].map(([id, branch, files, ahead]) => ({
      path: `~/shop.worktrees/${branch}`,
      card: id,
      thread: OPEN,
      name: "shop",
      kind: "worktree",
      branch,
      base: "main",
      files,
      ahead: Array.from({ length: ahead }, (_, i) => commit(`${id}a${i}e90`, `Step ${i + 1}`, 60 * (i + 2))),
      recent: [],
    })),
  ];

  let id = 1000;
  const say = (sender, text, min, more = {}) => ({
    id: id++,
    group_id: OPEN,
    sender,
    text,
    mentions: [],
    kind: "chat",
    reply_to: null,
    attachments: [],
    created_at: ago(min),
    ...more,
  });
  const messages = [
    say(
      "boss",
      "One in three customers leaves on the second page of the checkout. Can we put it all on one page?",
      196,
    ),
    say(
      "Lin",
      "Yes. Address, delivery and payment go under each other, and each closes to one line once it is filled in. Mei builds the page, Jun writes the tests for declined cards, and Bo tries it on a small phone at the end.\n\nI'll show you pictures of every step before it goes live.",
      194,
    ),
    say(
      "Mei",
      "@Hao the total has to stay in view while the page scrolls. Does the server send it with every change of the cart, or only at the end?",
      171,
      { mentions: ["Hao"] },
    ),
    say(
      "Hao",
      "@Mei with every change, in `cart.total`. The tax comes with it, so nothing has to be worked out on the page.",
      168,
      { mentions: ["Mei"] },
    ),
    say(
      "Bo",
      "I went through today's checkout on three phones. What stopped me, worst first:\n\n| What happens | Where | Phones |\n| --- | --- | ---: |\n| The keyboard covers the Pay button | Payment | 3 of 3 |\n| Going back empties the address | Address | 2 of 3 |\n| The delivery day is cut off | Delivery | 1 of 3 |\n\nThe first one alone explains most of the people who leave.",
      142,
    ),
    say("boss", "The keyboard one surprises me. Please fix that first, whatever happens with the rest.", 133),
    say(
      "Lin",
      'It goes first. Mei moves the button above the keyboard today (#card-42), and Jun adds a test so that it cannot come back:\n\n```ts\nawait page.tap("#card-number");\nawait expect(page.getByRole("button", { name: "Pay" })).toBeInViewport();\n```',
      131,
    ),
    say(
      "Mei",
      "The Pay button now stays above the keyboard on all three phones. This is the page with address and delivery filled in:",
      64,
      { attachments: ["checkout.svg"] },
    ),
    say("boss", "Much better. Can the total be a little larger?", 58),
    say("Mei", "Done, it has the size of the headings now.", 52),
    say("Fang", "What a customer typed now stays when the page is reloaded (#card-44). Checked in three browsers.", 26),
    say(
      "Mei",
      "@Jun which answer does the bank send for a card that has run out? I only have the one for no money left.",
      25,
      {
        mentions: ["Jun"],
      },
    ),
    say("Jun", "@Mei `expired_card`. There are nine in all, and #card-43 has a test for each.", 24, {
      mentions: ["Mei"],
    }),
    say("Chen", "@Hao the order now keeps the delivery day. Can you send it with the total?", 24, {
      mentions: ["Hao"],
    }),
    say("Hao", "@Chen yes, as `cart.day`. It is empty until an address is filled in.", 23, { mentions: ["Chen"] }),
    say(
      "Mei",
      "@Jun then I group them: three can be tried again, six need another card. The page says which of the two it is, and never the bank's own words.",
      22,
      { mentions: ["Jun"] },
    ),
    say("boss", "Good. How far is the page itself?", 21),
    say(
      "Lin",
      "The three parts are on one page and close as they should. Left:\n\n- the message when a card is declined\n- the way back from payment to address on a phone\n\nMei and Jun are on those two now.",
      20,
      { run_id: runs.find((r) => r.member === "Lin" && r.status === "ok").id },
    ),
    say("system", "Dawei's turn failed", 18, {
      kind: "system",
      meta: {
        code: "turn_failed",
        params: {
          member: "Dawei",
          error: "agy session/new: Authentication required",
          run: runs.find((r) => r.status === "failed").id,
          seconds: 16 * 60,
          card: { id: 49, title: "Send order mails again after the mail server was away" },
        },
      },
    }),
    say("Mei", "Reading how the bank's answer reaches the page.", 9, { kind: "aside" }),
    say("Mei", "The message for a declined card goes under the total, where people look at that moment.", 7, {
      kind: "aside",
    }),
    say("Xiaoyu", "Who pays the fee when an order is refunded? The bank keeps 0.30 each time.", 6, {
      kind: "ask",
      mentions: ["boss"],
      ask: {
        prompt: "Who pays the fee when an order is refunded? The bank keeps 0.30 each time.",
        options: [
          { id: "A", label: "The shop pays it" },
          { id: "B", label: "Take it off the refund" },
        ],
        recommended: "A",
      },
    }),
  ];
  // the short conversations of the other open threads
  const elsewhere = {
    [MAIN]: [
      say("boss", "The search answers too slowly on my phone.", 420, {
        meta: { moved_to: { thread: 3, message: 1 } },
      }),
      say("boss", "How are we doing this week?", 330),
      say(
        "Lin",
        "Three things are under way: the checkout on one page, a faster search, and the shop in Dutch and German. The new prices are live since this morning.\n\nThe checkout needs a decision from you on refunds.",
        300,
      ),
      say("boss", "The photos make the last step slow.", 8, {
        meta: { where: { threads: [6, 3, 20], title: "Smaller photos in the last step" } },
      }),
    ],
    3: [
      say("boss", "Search takes too long. Can it answer while I am still typing?", 70),
      say(
        "Hao",
        "It takes 640 ms today, most of it for the ranking. I bring that under 100 ms with the same results.",
        66,
      ),
      say(
        "Jun",
        "The 200 searches people make most are in a test now, with the results they give today. If one changes, we see it.",
        31,
      ),
      say("Hao", "Down to 180 ms, the ranking is next.", 9),
    ],
    4: [
      say("boss", "We open in Germany and the Netherlands in March. The shop needs both languages.", 400),
      say("Chen", "The cart is done in both languages. Help pages next.", 74),
    ],
  };
  for (const [gid, list] of Object.entries(elsewhere)) for (const m of list) m.group_id = Number(gid);

  const group = (gid, title, more = {}) => ({
    id: gid,
    name: title,
    cwd: "~/shop",
    created_at: ago(3000 - gid),
    conversation_snapshot: true,
    last_message_id: 0,
    waiting: 0,
    at_work: [],
    threads: true,
    ...(gid === MAIN ? {} : { project: MAIN }),
    ...more,
    ...(window.lookQuiet && more.at_work ? { at_work: more.at_work.filter((n) => n === "Mei") } : {}),
  });
  const busy = TEAM.filter((m) => !MORE.includes(m.name) && m.status === "working").map((m) => m.name);
  const groups = [
    group(MAIN, "Shop", {
      last_at: ago(300),
      last_line: { who: "Lin", text: "The checkout needs a decision from you on refunds." },
    }),
    group(OPEN, "Checkout on one page", {
      at_work: busy,
      waiting: 1,
      failed: ["Dawei"],
      last_at: ago(6),
      last_line: { who: "Xiaoyu", text: "Who pays the fee when an order is refunded?" },
    }),
    group(3, "Search feels slow", {
      at_work: ["Hao"],
      last_at: ago(9),
      last_line: { who: "Hao", text: "Down to 180 ms, the ranking is next." },
    }),
    group(4, "Shop in Dutch and German", {
      last_at: ago(74),
      last_line: { who: "Chen", text: "Cart is done, help pages next." },
    }),
    group(6, "`product.html` loads slowly on a phone", {
      at_work: ["Bo", "Rui"],
      last_at: ago(3),
      last_line: { who: "Bo", text: "Measuring the product page on the small phone." },
    }),
    group(7, "Mails about late parcels", {
      waited_for: ["Dawei"],
      last_at: ago(38),
      last_line: { who: "Dawei", text: "Waiting for the parcel service to answer." },
    }),
    group(8, "What do people search for and not find?", {
      failed: ["Dawei"],
      last_at: ago(210),
      last_line: { who: "Tao", text: "The list is in the knowledge base." },
    }),
    ...["Gift cards", "Orders by phone", "Stock at the door", "Faster start page", "Returns without paper"]
      .map((title, i) =>
        group(9 + i, title, { at_work: MORE.filter((_, n) => n % 5 < 3 && n % 7 === i), last_at: ago(4 + i) }),
      )
      .filter((g) => g.at_work.length),
    ...[
      ["Prices with tax", "Both prices show in the cart", 51],
      ["Larger buttons in the cart", "Live since Monday", 190],
      ["Help page for changed orders", "Published in three languages", 1500],
    ].map(([title, result, min], i) => group(20 + i, title, { closed_at: ago(min), result, last_at: ago(min) })),
    ...["Garden planner", "Tax letters", "Family recipes", "Bike routes"].map((title, i) =>
      group(60 + i, title, { project: undefined, threads: false, last_at: ago(900 + i * 700) }),
    ),
  ];

  groups.find((g) => g.id === 21).merged_into = 3;
  groups.find((g) => g.id === 20).origin = { thread: 3, message: 1 };

  if (size < 12) groups.splice(2, 5);
  // a thread is a task here: what each is for, whose it is, how it stands
  groups[0].thread_tasks = true;
  const goals = {
    [OPEN]: ["Address, delivery and payment on one page, on every phone", "Lin", 5, 14],
    3: ["Results in under 100 ms while one is typing", "Hao", 2, 4],
    4: ["The whole shop in both languages by March", "Chen", 1, 3],
    6: ["A product page shows its photos within a second", "Bo", 1, 3],
    7: ["One mail when a parcel is late, not three", "Dawei", 0, 2],
    8: ["", "Dawei", 0, 0],
    20: ["", "Xiaoyu", 1, 1],
  };
  for (const g of groups.filter((x) => x.project === MAIN)) {
    const [goal, owner, done, total] = goals[g.id] ?? ["", "Lin", 1, 1];
    const state = g.closed_at
      ? "done"
      : g.waiting
        ? "asks"
        : g.at_work.length
          ? "working"
          : g.waited_for?.length
            ? "waits"
            : "idle";
    g.work = { goal, owner, state, since: g.last_at, note: null, steps: { done, total }, after: [], waiting_on: [] };
    // as the owner of a thread writes it when it takes more than a line, and what the daemon reads out of it
    if (g.id === OPEN)
      Object.assign(g.work, { goal: `Outcome: ${goal}\n\nThe old pages stay until then.`, outcome: goal });
  }

  // `--threads few|many`: the list of a project with few threads, or with fifteen open ones in every state
  if (window.lookThreads) {
    const many = window.lookThreads === "many";
    const open = [
      // id, title, state, minutes since the last message, minutes in this state, who spoke, the words, more
      [
        6,
        "Product page loads slowly on a phone",
        "working",
        2,
        41,
        "Bo",
        "Measuring the product page on the small phone.",
      ],
      [OPEN, "Checkout on one page", "asks", 6, 6, "Xiaoyu", "Who pays the fee when an order is refunded?"],
      [4, "Shop in Dutch and German", "idle", 74, 70, "Chen", "The cart is done, help pages come next week."],
      ...(many
        ? [
            [3, "Search feels slow", "working", 9, 130, "Hao", "Down to 180 ms, the ranking is next."],
            [9, "Gift cards", "working", 14, 22, "Mei", "The card shows its balance in the cart."],
            [
              7,
              "Mails about late parcels",
              "idle",
              38,
              35,
              "Dawei",
              "",
              { blocked: "The parcel service refuses our key." },
            ],
            [10, "Orders by phone", "waits", 52, 50, "Tao", "", { waiting_on: [9] }],
            [11, "Stock at the door", "working", 65, 180, "Rui", "Counting the shelves in the second hall."],
            [8, "What do people search for and not find?", "idle", 210, 205, "Dawei", "", { failed: true }],
            [12, "Faster start page", "idle", 260, 255, "Hao", "The first picture comes after 0.9 seconds."],
            [
              13,
              "Returns without paper",
              "idle",
              400,
              390,
              "Fang",
              "The code replaces the slip in the parcel.",
              { to_boss: { message: 100_000, who: "Fang", text: "The code replaces the slip in the parcel." } },
            ],
            [14, "Weekly numbers for the shop owner", "idle", 1500, 1490, "Tao", "The first mail went out on Monday."],
            [
              15,
              "A drawing for the empty cart",
              "idle",
              1900,
              1890,
              "Rui",
              "Three drawings are in the knowledge base.",
            ],
            [16, "Opening hours on the map", "idle", 3100, 3000, "Mei", "The map reads the hours from the settings."],
            [17, "Shorter words on the buttons", "idle", 4500, 4400, "Chen", "The list of words is agreed."],
          ]
        : []),
    ].map(([id, title, state, last, since, who, text, more = {}]) => {
      const owner = who === "Xiaoyu" ? "Lin" : who;
      const g = group(id, title, {
        last_at: ago(last),
        last_line: { who, text: text || "I look at it again tomorrow." },
        waiting: state === "asks" ? 1 : 0,
        // (the rows of the thread that is open are the team as it stands above)
        at_work: id === OPEN ? busy : state === "working" ? [who] : [],
        failed: more.failed ? [who] : [],
      });
      const { failed: _, ...rest } = more;
      g.work = { goal: title, owner, state, since: ago(since), note: null, steps: { done: 1, total: 3 }, after: [] };
      Object.assign(g.work, { waiting_on: [], ...rest });
      return g;
    });
    // one was split off another
    if (many) open.find((g) => g.id === 9).origin = { thread: OPEN, message: 1 };
    const closed = [
      ["Prices with tax", "Both prices show in the cart", 51],
      ["Larger buttons in the cart", "Live since Monday", 190],
      ["Help page for changed orders", "Published in three languages", 1500],
      ["Vouchers from the newsletter", "Every voucher works once", 2900],
      ["Photos of the new season", "All 140 photos are in the shop", 4400],
      ["Post code finds the town", "Works for five countries", 5800],
      ["Mail after an order", "One mail, with the bill in it", 7300],
      ["Dark colours at night", "Follows the phone", 8700],
      ["Older orders in the account", "Three years back", 10200],
      ["Cookie question", "One line at the bottom", 11600],
      ["Names of the sizes", "The same on every page", 13000],
    ].map(([title, result, min], i) => {
      const g = group(20 + i, title, { closed_at: ago(min), result, last_at: ago(min) });
      g.work = { goal: title, owner: "Lin", state: "done", since: ago(min), note: null };
      Object.assign(g.work, { steps: { done: 1, total: 1 }, after: [], waiting_on: [] });
      return g;
    });
    const others = groups.filter((g) => g.id !== MAIN && g.project !== MAIN);
    groups.splice(1, groups.length, ...open, ...closed, ...others);
  }

  // `--main 6`: only the Main thread, with so many at work
  if (window.lookMain) {
    groups.splice(1, groups.length, ...groups.filter((g) => g.id !== MAIN && g.project !== MAIN));
    groups[0].at_work = TEAM.slice(0, window.lookMain).map((m) => m.name);
  }

  let send = () => {};
  /** Threads stand still: the owner of one failed, one was stopped, nobody goes on with the third; and in
   *  Headquarters the lead failed. */
  let stopped = false;
  const stop = () => {
    stopped = true;
    runs.find((r) => r.member === "Chen").status = "stopped";
    groups.find((g) => g.id === 7).failed = ["Dawei"];
    groups.find((g) => g.id === 4).stopped = ["Chen"];
    groups.find((g) => g.id === 8).failed = [];
    for (const [id, name, status] of [
      [7, "Dawei", "error"],
      [4, "Chen", "stopped"],
      [8, "Dawei", "idle"],
      [MAIN, "Lin", "error"],
    ])
      send({ kind: "member", group_id: id, member: { ...teamOf(id).find((m) => m.name === name), status } });
    for (const id of [7, 4, 8])
      send({
        kind: "work",
        group_id: id,
        work: { ...groups.find((g) => g.id === id).work, state: "stopped", since: ago(6) },
      });
  };

  /** The turn of a member with a step in a thread fails while nobody else is at work there. */
  const helperFailed = () => {
    const g = groups.find((x) => x.id === 4);
    g.failed = ["Bo"];
    runs.find((r) => r.member === "Bo").error = "The connection was lost.";
    send({ kind: "member", group_id: 4, member: { ...teamOf(4).find((m) => m.name === "Bo"), status: "error" } });
    send({ kind: "work", group_id: 4, work: { ...g.work, holders: ["Bo", "Chen"] } });
  };
  /** The last word in a thread at rest is a question to the boss, as an ordinary message, not read yet. */
  const toBoss = () => {
    const g = groups.find((x) => x.id === 4);
    const text = "The German button is too long for the cart. Two lines, or a shorter word: which do you want?";
    const said = { id: 100_001, group_id: 4, sender: "Bo", text, mentions: ["boss"], kind: "chat", created_at: ago(3) };
    (elsewhere[4] ??= []).push({ reply_to: null, attachments: [], meta: null, ...said });
    g.at_work = [];
    send({
      kind: "work",
      group_id: 4,
      work: { ...g.work, state: "idle", since: ago(3), to_boss: { message: 100_001, who: "Bo", text } },
    });
  };
  /** A task in a thread at rest is stuck, and nobody is at work on it. */
  const blocked = () => {
    const g = groups.find((x) => x.id === 4);
    g.at_work = [];
    const text = "The translation service refuses our key since this morning.";
    send({ kind: "work", group_id: 4, work: { ...g.work, state: "idle", since: ago(3), blocked: text } });
  };
  /** The result of a thread is in, and somebody is still at work there. */
  const resultAtWork = () => {
    const g = groups.find((x) => x.id === 4);
    g.at_work = ["Chen"];
    const text = "The whole shop is there in Dutch and German, with the help pages and the mails.";
    const reached = { text, message: 100_002, by: "Chen", at: ago(3) };
    send({ kind: "work", group_id: 4, work: { ...g.work, state: "working", since: ago(3), reached } });
  };
  const steps = [
    { ...card(81, "German texts for the help pages", "doing", "Bo", 74), group_id: 4 },
    { ...card(82, "Dutch texts for the help pages", "todo", "Chen", 80), group_id: 4 },
    { ...card(83, "The cart in both languages", "done", "Chen", 90), group_id: 4 },
  ];
  // ... and of a closed one
  const closedSteps = [{ ...card(71, "Both prices in the cart on a small phone", "done", "Mei", 60), group_id: 20 }];
  const tasksOf = (gid) => ({ [OPEN]: cards, 4: steps, 20: closedSteps })[gid] ?? [];

  const event = (kind, more) => send({ kind, group_id: OPEN, ...more });
  /** A member of the open thread begins a step, and a turn if it was at rest. */
  function step(name, kind, target) {
    const m = TEAM.find((x) => x.name === name);
    const action = { kind, target, since: new Date().toISOString() };
    let turn = runs.find((r) => r.member === name && r.status === "running");
    if (!turn) {
      turn = { ...runs.find((r) => r.member === name), id: run++, status: "running", ended_at: null, error: null };
      Object.assign(turn, { started_at: new Date().toISOString(), steps: 0, files: [], recent: [] });
      runs.unshift(turn);
    }
    turn.steps++;
    turn.recent = [...turn.recent, action];
    Object.assign(m, { status: "working", waiting: null, action });
    event("member", { member: { ...m, group_id: OPEN } });
    event("run", { run: { ...turn } });
  }
  /** Something is said in the open thread, now. */
  function tell(sender, text, more) {
    const said = say(sender, text, 0, { created_at: new Date().toISOString(), ...more });
    (more?.group_id === undefined || more.group_id === OPEN ? messages : (elsewhere[more.group_id] ??= [])).push(said);
    event(said.kind === "aside" ? "aside" : "message", { message: said });
    return said;
  }
  /** What the lead does with a message of the boss: words while at work, then the answer. */
  function answer() {
    const aside = (text) => () => tell("Lin", text, { kind: "aside" });
    setTimeout(aside("Looking at what is still open for the phone."), 700);
    setTimeout(aside("Bo has two steps left, both on the small phone."), 1500);
    setTimeout(
      () =>
        tell(
          "Lin",
          "Yes, this afternoon. Two things are left:\n\n1. Bo goes through it once more on the small phone\n2. Jun runs the tests for declined cards\n\nYou get the pictures of every step before it goes live.",
        ),
      2300,
    );
  }
  const answered = new Set();
  const asks = () => messages.filter((m) => m.kind === "ask" && !answered.has(m.id));

  const COMMITS = [
    ["Prices show with and without tax", "Hao", 52],
    ["Keep what was typed when the page is reloaded", "Fang", 27 * 60],
    ["Order mails name the delivery day", "Dawei", 29 * 60],
    ["The cart opens on a phone without a jump", "Bo", 50 * 60],
    ["One place for the address rules", "Mei", 74 * 60],
  ];

  /** The project's people as they are in one thread. */
  function teamOf(gid) {
    const at_work = groups.find((g) => g.id === gid)?.at_work ?? [];
    return (gid < 60 ? TEAM : TEAM.slice(0, 1)).map((m) => ({
      ...m,
      group_id: gid,
      ...(gid === OPEN && !MORE.includes(m.name)
        ? {}
        : { status: at_work.includes(m.name) ? "working" : "idle", waiting: null }),
      ...((gid === OPEN && !MORE.includes(m.name)) || at_work.includes(m.name) ? {} : { action: null }),
      // (a thread whose owner's turn ended in an error)
      ...(gid === 8 && m.name === "Dawei" ? { status: "error" } : {}),
    }));
  }

  const inMin = (min) => new Date(now + min * 60_000).toISOString();
  const atLocal = (daysAhead, hour, minute) => {
    const d = new Date(now);
    d.setDate(d.getDate() + daysAhead);
    d.setHours(hour, minute, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.toISOString();
  };
  let wakeups = [
    {
      id: 201,
      group_id: MAIN,
      project_id: MAIN,
      project_name: "Shop",
      thread_title: null,
      member_id: 1,
      member: "Lin",
      note: "Send daily order and refund summary to the shop owner",
      due_at: atLocal(0, 9, 0),
      cmd: null,
      cwd: null,
      every: 60,
      card: null,
      created_at: ago(60 * 24 * 12),
      checks: 0,
      last_at: null,
      last_code: null,
      last_out: null,
      repeat: { kind: "daily", at: "09:00" },
      runs: 12,
      last_fired_at: ago(45),
      last_run_status: "ok",
      last_run_error: null,
      last_run_at: ago(42),
      last_msg_id: 1001,
      last_skipped_at: null,
    },
    {
      id: 202,
      group_id: OPEN,
      project_id: MAIN,
      project_name: "Shop",
      thread_title: "Checkout on one page",
      member_id: 3,
      member: "Jun",
      note: "Run checkout regression suite and report flaky tests",
      due_at: atLocal(1, 10, 30),
      cmd: null,
      cwd: null,
      every: 60,
      card: 43,
      created_at: ago(60 * 24 * 5),
      checks: 0,
      last_at: null,
      last_code: null,
      last_out: null,
      repeat: { kind: "weekly", days: [1, 3, 5], at: "10:30" },
      runs: 4,
      last_fired_at: ago(12),
      last_run_status: "running",
      last_run_error: null,
      last_run_at: null,
      last_msg_id: 1002,
      last_skipped_at: null,
    },
    {
      id: 203,
      group_id: 7,
      project_id: MAIN,
      project_name: "Shop",
      thread_title: "Mails about late parcels",
      member_id: 8,
      member: "Dawei",
      note: "Follow up on undelivered parcel alerts",
      due_at: atLocal(0, 18, 0),
      cmd: null,
      cwd: null,
      every: 60,
      card: 49,
      created_at: ago(60 * 24 * 3),
      checks: 0,
      last_at: null,
      last_code: null,
      last_out: null,
      repeat: { kind: "weekly", days: [1, 2, 3, 4, 5], at: "18:00" },
      runs: 3,
      last_fired_at: ago(18),
      last_run_status: "failed",
      last_run_error: "agy session/new: Authentication required",
      last_run_at: ago(18),
      last_msg_id: 1003,
      last_skipped_at: null,
    },
    {
      id: 204,
      group_id: 60,
      project_id: 60,
      project_name: "Garden planner",
      thread_title: null,
      member_id: 1,
      member: "Lin",
      note: "Check monthly frost dates and seed list",
      due_at: atLocal(4, 8, 0),
      cmd: null,
      cwd: null,
      every: 60,
      card: null,
      created_at: ago(60 * 24 * 40),
      checks: 0,
      last_at: null,
      last_code: null,
      last_out: null,
      repeat: { kind: "monthly", day: 1, at: "08:00" },
      runs: 2,
      last_fired_at: ago(60 * 24 * 25),
      last_run_status: "ok",
      last_run_error: null,
      last_run_at: ago(60 * 24 * 25),
      last_msg_id: 1004,
      last_skipped_at: null,
    },
    {
      id: 205,
      group_id: 61,
      project_id: 61,
      project_name: "Tax letters",
      thread_title: null,
      member_id: 1,
      member: "Lin",
      note: "Draft Q1 VAT reminder before filing deadline",
      due_at: inMin(140),
      cmd: null,
      cwd: null,
      every: 60,
      card: null,
      created_at: ago(50),
      checks: 0,
      last_at: null,
      last_code: null,
      last_out: null,
      repeat: null,
      runs: 0,
      last_fired_at: null,
      last_run_status: null,
      last_run_error: null,
      last_run_at: null,
      last_msg_id: null,
      last_skipped_at: null,
    },
    {
      id: 206,
      group_id: OPEN,
      project_id: MAIN,
      project_name: "Shop",
      thread_title: "Checkout on one page",
      member_id: 2,
      member: "Mei",
      note: "Wait for checkout CI build to finish",
      due_at: null,
      cmd: ["gh", "run", "view", "12345"],
      cwd: "~/shop",
      every: 120,
      card: 42,
      created_at: ago(14),
      checks: 6,
      last_at: ago(2),
      last_code: 1,
      last_out: "still running",
      repeat: null,
      runs: 0,
      last_fired_at: null,
      last_run_status: null,
      last_run_error: null,
      last_run_at: null,
      last_msg_id: null,
      last_skipped_at: null,
    },
    {
      id: 207,
      group_id: 3,
      project_id: MAIN,
      project_name: "Shop",
      thread_title: "Search feels slow",
      member_id: 5,
      member: "Hao",
      note: "Watch search benchmark completion",
      due_at: null,
      cmd: ["test", "-f", "bench.done"],
      cwd: "~/shop",
      every: 60,
      card: 46,
      created_at: ago(11),
      checks: 11,
      last_at: ago(1),
      last_code: 1,
      last_out: "exit 1",
      repeat: null,
      runs: 0,
      last_fired_at: null,
      last_run_status: null,
      last_run_error: null,
      last_run_at: null,
      last_msg_id: null,
      last_skipped_at: null,
    },
  ];
  if (window.lookEmptySchedules) wakeups = [];

  function handle(method, url, body) {
    const path = url.pathname.replace(/^\/api/, "");
    const q = url.searchParams;
    if (path === "/groups") return groups;
    if (path === "/wakeups") return wakeups;
    if (path === "/health") return { ok: true, version: "0.1.81" };
    if (path === "/pause") return { all: null, projects: [], waiting: [] };
    if (path === "/remote/host")
      return { enabled: false, port: null, addresses: [], name: "", invite: null, requests: [], devices: [] };
    if (/^\/engines\/\w+\/models$/.test(path))
      return ["Large", "Small"].map((n, i) => ({
        id: n.toLowerCase(),
        label: n,
        description: null,
        default: !i,
        efforts: ["low", "medium", "high"],
        default_effort: "medium",
      }));
    if (path === "/engines")
      return ["claude", "codex", "agy"].map((e) => ({ id: e, available: true, missing: false, error: null }));
    const one = path.match(/^\/runs\/(\d+)(\/log)?$/);
    if (one) return one[2] ? { text: "", before: 0, end: 0 } : runs.find((r) => r.id === Number(one[1]));
    const m = path.match(/^\/groups\/(\d+)(\/.*)?$/);
    if (!m) return [];
    const gid = Number(m[1]);
    const rest = m[2] ?? "";
    const here = gid === OPEN;
    const members = teamOf(gid);
    const words = here ? messages : (elsewhere[gid] ?? []);
    if (rest === "/office")
      return [...teamOf(MAIN), ...groups.filter((g) => g.project === gid && !g.closed_at).flatMap((g) => teamOf(g.id))];
    if (rest === "" && method === "PATCH") {
      if ("thread_tasks" in body) groups[0].thread_tasks = body.thread_tasks;
      return groups.find((g) => g.id === gid);
    }
    if (rest === "/work" && method === "PATCH") {
      const g = groups.find((x) => x.id === gid);
      g.work = { ...g.work, ...body };
      send({ kind: "work", group_id: gid, work: g.work });
      return g;
    }
    if (rest === "" && method === "GET")
      return {
        group: groups.find((g) => g.id === gid),
        members,
        cards: tasksOf(gid),
        messages: words,
        asks: here ? asks() : [],
      };
    if (rest === "/messages" && method === "POST") {
      const asked = messages.find((x) => x.id === body.reply_to && x.kind === "ask");
      const label = asked?.ask.options.find((o) => o.id === body.choice)?.label;
      const picked = `${body.choice}: ${label}`;
      if (asked) answered.add(asked.id);
      else if (here) answer();
      const sent = tell("boss", String(body.text || picked), {
        group_id: gid,
        reply_to: body.reply_to ?? null,
        ...(body.choice ? { answer: { ask: body.reply_to, choice: String(body.choice) } } : {}),
      });
      return sent;
    }
    if (rest === "/messages")
      return q.has("before")
        ? words.filter((x) => q.get("limit") === "1" && x.id === q.get("before") - 1)
        : words.filter((x) => !q.get("card") || x.text.includes(`#card-${q.get("card")}`));
    if (rest === "/asks") return here ? asks() : [];
    if (rest === "/changes") return { roots: gid < 60 ? roots : [], roots_hidden: gid < 60 ? 87 : 0, placed: true };
    if (rest === "/names") return { suggested: ["ada", "noor", "sam"], alike: null, model: false };
    if (rest === "/diff") return { text: DIFF };
    if (rest === "/graph")
      return {
        root: "",
        root_name: "shop",
        roots: [],
        head: "a1",
        worktrees: [],
        commits: (gid < 60 ? COMMITS : []).map(([subject, author, min], i, all) => ({
          sha: `a${i + 1}`,
          short: `${(0x3f2a91 + i * 0x51c3).toString(16)}0`.slice(0, 7),
          parents: all[i + 1] ? [`a${i + 2}`] : [],
          subject,
          author,
          committed_at: ago(min),
          refs: i ? [] : [{ kind: "head", name: "main", head: true }],
          is_head: !i,
        })),
        has_more: false,
        next_before: null,
      };
    if (rest === "/runs")
      return runs
        .filter(
          (r) =>
            (here || stopped || groups.find((g) => g.id === gid)?.failed?.length) &&
            (!q.get("member") || r.member === q.get("member")),
        )
        .slice(0, Number(q.get("limit") ?? 20));
    if (rest === "/tree")
      return q.get("path")
        ? ["parts", "index.ts", "README.md"].map((n) => ({
            name: n,
            path: `${q.get("path")}/${n}`,
            dir: !n.includes("."),
            size: 900,
          }))
        : ["docs", "server", "src", "tests", "package.json", "README.md"].map((n) => ({
            name: n,
            path: n,
            dir: !n.includes("."),
            size: null,
          }));
    if (rest === "/file")
      return { path: q.get("path"), size: 420, text: '{\n  "name": "shop",\n  "private": true\n}\n' };
    if (rest === "/library")
      return [
        {
          name: "tone-of-voice.md",
          summary: "How the shop talks to customers",
          by: "Fang",
          updated_at: ago(2000),
          size: 1800,
        },
        {
          name: "payment-providers.md",
          summary: "Which provider does what, and its fees",
          by: "Xiaoyu",
          updated_at: ago(900),
          size: 2600,
        },
      ];
    if (rest === "/library/doc")
      return {
        name: q.get("name"),
        summary: "",
        by: "Xiaoyu",
        updated_at: ago(900),
        size: 400,
        path: "",
        text: "Made-up document.",
      };
    const wid = rest.match(/^\/wakeups\/(\d+)$/);
    if (wid && method === "DELETE") {
      const target = Number(wid[1]);
      wakeups = wakeups.filter((w) => !(w.group_id === gid && w.id === target));
      send({ kind: "wakeups_changed", group_id: gid });
      return {};
    }
    if (/^\/cards(\?|$)/.test(rest)) return tasksOf(gid);
    const cid = rest.match(/^\/cards\/(\d+)$/);
    if (cid) return cards.find((c) => c.id === Number(cid[1]));
    return rest.startsWith("/members/") ? members.find((x) => x.name === rest.split("/")[2]) : [];
  }

  const load = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : (input.url ?? String(input)), location.href);
    // (the app's own files)
    if (url.origin === location.origin) return load(input, init);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    return new Response(JSON.stringify(handle(init?.method ?? "GET", url, body) ?? {}), {
      headers: { "content-type": "application/json" },
    });
  };
  window.EventSource = class {
    constructor() {
      send = (e) => queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(e) }));
      setTimeout(() => this.onopen?.(), 0);
    }
    close() {}
  };
  localStorage.setItem("quattro.seen", JSON.stringify(Object.fromEntries(groups.map((g) => [g.id, 99_999]))));
  // what was closed in the last hour came out since the boss looked
  localStorage.setItem("quattro.closings", JSON.stringify({ since: { 0: ago(60) }, read: {} }));
  const pauseProject = () => {
    const project = groups[0].id;
    const pause = {
      all: null,
      projects: [{ project, since: "2026-01-15T10:00:00Z" }],
      waiting: [{ project, members: 3 }],
    };
    send({ kind: "pause", pause });
  };
  window.look = {
    step,
    tell,
    stop,
    helperFailed,
    toBoss,
    resultAtWork,
    blocked,
    pauseProject,
    send: (e) => send(e),
    card: (id, more) =>
      event("card", {
        card: Object.assign(
          cards.find((c) => c.id === id),
          more,
        ),
      }),
    update: (waits_for) => send({ kind: "draining", waits_for }),
  };
})();
