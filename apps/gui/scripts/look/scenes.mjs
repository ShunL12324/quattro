// What shoot.mjs takes: the screens as pictures, and the moments of the film. `w` is its window (page, point, click, run).
import { FILES_MOMENTS, FILES_SCREENS } from "./pages-files.mjs";
import { MEMBER_MOMENTS, MEMBER_SCREENS } from "./pages-members.mjs";
import { SETTINGS_MOMENTS, SETTINGS_SCREENS } from "./pages-settings.mjs";
import { TASK_MOMENTS, TASK_SCREENS } from "./pages-tasks.mjs";
import { chooseTab, taskList, together } from "./panel.mjs";

const at = (w, selector, hasText) => w.page.locator(`${selector}:visible`, hasText && { hasText }).first();
const tab = (w, id) => w.page.locator(`.panel-tabs:visible [role=tab][data-v="${id}"]`);
/** A tab of the right side, from "…" when it does not fit. */
const choose = async (w, id) => {
  if (id !== "members" && id !== "library") await panel(w);
  await chooseTab(w, id);
};
const task = (w, title) => at(w, ".task-card .task-body", title);
/** In a narrow window the right side is folded away at first. */
async function panel(w) {
  const toggle = at(w, ".dock-toggle");
  if ((await toggle.getAttribute("aria-expanded")) === "true") return;
  await w.click(toggle);
  await w.run(0.6);
}
/** ... with the list of the tasks. */
async function tasks(w) {
  await panel(w);
  await taskList(w);
}
/** Opens a member, also one behind "resting" or "Elsewhere in the project". */
async function openMember(w, name) {
  await choose(w, "members");
  const find = () =>
    w.page.locator(".members-tab .member-summary:visible, .team-rest .resting:visible", { hasText: name }).first();
  for (let i = 0; i < 3 && !(await find().count()); i++) {
    const fold = at(w, '.team-list .quiet-line[aria-expanded="false"]');
    if (!(await fold.count())) break;
    await w.click(fold);
    await w.run(0.4);
  }
  await w.click(find());
}

/** The project's own chat: the card above the threads. */
const HEADQUARTERS = ".hq-card";

/** Something is said in the open thread: sender, words, and what else the message has. */
const tell = (w, ...args) => w.page.evaluate((a) => void window.look.tell(...a), args);
const LONG = `## What the week of tests says

I went through **every order of the last seven days**, 4,218 in all. The new page is better in each of the three things we wanted, and worse in one.

### Better

1. People finish more often: 71 in 100, before it was 58.
2. They need less time, about 40 seconds less on a phone.
3. Nobody lost an address when the page was reloaded.

### Worse

- The page is heavier. On a slow line the first picture comes after 2.4 seconds.
  - Most of it is the map in the delivery part.
  - The map could wait until somebody opens it.
- The field for a voucher is overlooked.

> A customer wrote: "I looked for the voucher for five minutes, then I gave up and paid the full price."

The numbers come from \`reports/checkout/2026-week-02.csv\`, and the page with all of them is https://shop.example/reports/checkout/2026/week-02?compare=2026-week-01&group=device

---

What I would do next, in this order: the map waits, the voucher goes beside the total, and then we look at the numbers again in a week.`;
const CODE = `This is the whole change, it is small:

\`\`\`ts
export function groupAnswers(code: string): "again" | "other-card" {
  // the bank's words never reach the page, only which of the two it is
  const again = new Set(["no_money_left", "limit_reached", "bank_not_reached"]);
  return again.has(code) ? "again" : "other-card"; // everything the bank does not know is answered with another card
}
\`\`\`

Run it with \`pnpm test checkout\`.`;
const ask = (prompt, options, recommended) => ({
  kind: "ask",
  mentions: ["boss"],
  ask: { prompt, options: options.map((label, i) => ({ id: "ABCD"[i], label })), recommended },
});
const LONG_ASK = `Which parcel service do we take for the Netherlands?

All three bring a parcel in two days. They differ in price and in what happens when nobody is at home:

| Service | Price | Nobody at home |
| --- | ---: | --- |
| North | 4.10 | goes to a neighbour |
| Quick | 5.30 | second try the next day |
| Local | 3.80 | customer picks it up |`;

export const SCREENS = [
  { name: "main window", go: async () => {} },
  { name: "the whole goal", go: (w) => w.click(at(w, ".heading-goal")) },
  {
    name: "knowledge from the head",
    go: (w) => choose(w, "library"),
  },
  { name: "schedules", go: (w) => w.click(at(w, ".rail-schedules")) },
  {
    name: "list under the title",
    go: async (w) => {
      await w.page.setViewportSize({ width: 820, height: 700 });
      await w.run(0.5);
      await w.click(w.page.locator(".thread-heading button"));
    },
  },
  // the thread list with `--threads few|many`: beside the main thread, and what closes and reopens one
  { name: "threadlist", go: (w) => w.click(at(w, HEADQUARTERS)) },
  {
    name: "threadlist closed window",
    async go(w) {
      await w.click(at(w, HEADQUARTERS));
      await w.click(at(w, '.thread-pane [data-part="closed"] .quiet-line'));
    },
  },
  {
    name: "threadlist close menu",
    async go(w) {
      await w.click(at(w, HEADQUARTERS));
      await w.click(at(w, ".thread-row", "Dutch and German"), { button: "right" });
      await w.run(0.4);
      await w.point(w.page.locator(".menu:visible .menu-item").last());
    },
  },
  {
    name: "threadlist closed one open",
    async go(w) {
      await w.click(at(w, HEADQUARTERS));
      await w.click(at(w, '.thread-pane [data-part="closed"] .quiet-line'));
      await w.run(0.6);
      await w.click(at(w, ".finished-row"));
    },
  },
  // in a narrow window, and one that was merged into another
  ...[
    ["threadlist closed one narrow", 0, 1200],
    ["threadlist closed one default", 0, 1360],
    ["threadlist closed one least", 0, 960],
    ["threadlist merged one open", 1],
    ["threadlist merged one narrow", 1, 1200],
  ].map(([name, nth, width]) => ({
    name,
    async go(w) {
      await w.click(at(w, HEADQUARTERS));
      await w.click(at(w, '.thread-pane [data-part="closed"] .quiet-line'));
      await w.run(0.6);
      await w.click(w.page.locator(".finished-row:visible").nth(nth));
      if (!width) return;
      await w.page.setViewportSize({ width, height: 700 });
      await w.run(0.5);
    },
  })),
  { name: "new thread", go: (w) => w.click(at(w, ".thread-pane-head .ib")) },
  {
    name: "log of a failure",
    async go(w) {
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
    },
  },
  {
    name: "task page",
    async go(w) {
      await tasks(w);
      await w.click(task(w, "Checkout on one page"));
    },
  },
  {
    name: "headquarters",
    async go(w) {
      await w.click(at(w, HEADQUARTERS));
    },
  },
  {
    name: "changes list",
    async go(w) {
      await choose(w, "changes");
      await w.page.setViewportSize({ width: 1440, height: 1900 });
      await w.run(0.6);
    },
  },
  {
    name: "changes open",
    async go(w) {
      await choose(w, "changes");
      await w.page.setViewportSize({ width: 1440, height: 1900 });
      await w.click(at(w, ".change-head"));
      await w.run(0.8);
    },
  },
  {
    name: "finished tasks",
    async go(w) {
      await w.click(at(w, HEADQUARTERS));
      await tasks(w);
      await w.click(at(w, ".task-tab .quiet-line"));
    },
  },
  {
    name: "tasks unfolded",
    go: tasks,
  },
  {
    name: "dropped tasks",
    async go(w) {
      await tasks(w);
      await w.click(w.page.locator(".task-tab .quiet-line").last());
      await w.page.locator(".tasks-tab .task-card").last().scrollIntoViewIfNeeded();
    },
  },
  {
    name: "dropped subtask",
    async go(w) {
      await tasks(w);
      await w.click(task(w, "Checkout on one page"));
      await w.click(w.page.locator(".subtask-sec .quiet-line").last());
      await w.click(at(w, ".subtask-sec .task-body", "Let the customer pay in three parts"));
    },
  },
  { name: "panel members", go: (w) => choose(w, "members") },
  {
    name: "panel members all",
    async go(w) {
      await choose(w, "members");
      const closed = w.page.locator('.team-list .quiet-line[aria-expanded="false"]:visible');
      while (await closed.count()) {
        await w.click(closed.first());
        await w.run(0.4);
      }
    },
  },
  {
    name: "panel map",
    async go(w) {
      await choose(w, "tasks");
      await w.click(at(w, '.tasks-head [data-v="map"]'));
      await w.run(0.6);
    },
  },
  {
    name: "panel main",
    async go(w) {
      await at(w, HEADQUARTERS).click();
      await w.run(0.6);
      await panel(w);
    },
  },
  {
    name: "panel main question clicked",
    async go(w) {
      await at(w, HEADQUARTERS).click();
      await w.run(0.6);
      await panel(w);
      const link = await at(w, ".flat-ov-row > .chat-link").boundingBox();
      await w.page.mouse.click(link.x + link.width / 2, link.y + link.height / 2);
      await w.run(1);
    },
  },
  {
    name: "panel main members",
    async go(w) {
      await at(w, HEADQUARTERS).click();
      await w.run(0.6);
      await choose(w, "members");
    },
  },
  {
    name: "panel menu",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".panel-tabs-row > .tool"));
      await w.run(0.4);
      await w.click(w.page.locator("[role=menu]:popover-open [data-action-id=together]"));
      await w.run(0.5);
    },
  },
  {
    name: "tasks and project",
    async go(w) {
      await panel(w);
      await together(w, "changes");
    },
  },
  {
    name: "project settings",
    async go(w) {
      await choose(w, "settings");
    },
  },
  {
    name: "paused project",
    async go(w) {
      await w.page.evaluate(() => window.look.pauseProject());
      await w.run(0.6);
    },
  },
  {
    name: "update waits",
    async go(w) {
      await w.page.evaluate(() => window.look.update(["Fang", "Hao"]));
      await w.run(11);
    },
  },
  {
    name: "message menu",
    async go(w) {
      await at(w, HEADQUARTERS).click();
      await w.run(0.6);
      await at(w, ".message.own").click({ button: "right" });
    },
  },
  {
    name: "search",
    async go(w) {
      await w.click(at(w, ".search-trigger"));
    },
  },
  {
    name: "search tasks everywhere",
    async go(w) {
      await at(w, HEADQUARTERS).click();
      await w.run(0.6);
      await w.click(at(w, ".search-trigger"));
      await w.page.locator(".palette-search input").fill("cart");
      await w.run(1);
    },
  },
  {
    name: "search task opened",
    async go(w) {
      await at(w, HEADQUARTERS).click();
      await w.run(0.6);
      await w.click(at(w, ".search-trigger"));
      await w.page.locator(".palette-search input").fill("both languages");
      await w.run(1);
      await w.click(at(w, ".palette-entry", "#83"));
      await w.run(1);
    },
  },
  {
    name: "member page",
    async go(w) {
      await openMember(w, "Mei");
    },
  },
  {
    name: "member who asks",
    async go(w) {
      await openMember(w, "Xiaoyu");
    },
  },
  {
    name: "settings",
    async go(w) {
      await w.click(at(w, ".rail-settings-btn"));
    },
  },
  {
    name: "dialog with menu",
    async go(w) {
      await tasks(w);
      await w.click(task(w, "Checkout on one page"));
      await w.run(0.6);
      await w.click(at(w, ".task-card.is-open > .task-line > .tool"));
      await w.run(0.4);
      await w.click(w.page.locator("[role=menu]:popover-open [data-action-id=add-sub]"));
      await w.run(0.6);
      await w.click(w.page.locator("dialog[open] .select-trigger").first());
    },
  },
  { name: "decisions", go: (w) => w.click(at(w, ".inbox")) },
  { name: "new project", go: (w) => w.page.keyboard.press("Control+n") },
  {
    name: "add member",
    async go(w) {
      await choose(w, "members");
      await w.click(at(w, ".members-head .btn"));
    },
  },
  {
    name: "notifications",
    async go(w) {
      await w.click(at(w, ".rail-settings-btn"));
      await w.run(0.5);
      await w.click(at(w, '.settings-nav [role=tab][data-section="notifications"]'));
    },
  },
  {
    name: "member settings",
    async go(w) {
      await openMember(w, "Dawei");
      await w.run(0.5);
      await w.click(at(w, ".profile-setup-head"));
      await w.run(0.5);
      await w.page.mouse.wheel(0, 900);
    },
  },
  { name: "empty chat", go: (w) => w.click(at(w, ".rail button", "Garden planner")) },
  {
    name: "mention list",
    async go(w) {
      await w.click(at(w, ".composer textarea"));
      await w.page.keyboard.type("@");
    },
  },
  {
    name: "knowledge folders",
    async go(w) {
      await choose(w, "library");
      await w.click(w.page.locator(".library-actions:visible button").last());
      await w.click(at(w, ".menu-item", /Organize|整理/));
      await w.click(at(w, ".collection"));
    },
  },
  {
    name: "knowledge picked",
    async go(w) {
      await choose(w, "library");
      await w.click(w.page.locator(".library-actions:visible button").last());
      await w.click(at(w, ".menu-item", /Organize|整理/));
      await w.click(at(w, ".candidate"));
    },
  },
  {
    name: "document open",
    async go(w) {
      await choose(w, "library");
      await w.click(at(w, ".side-dock button", "payment-providers"));
    },
  },
  {
    name: "folders above a file",
    async go(w) {
      await choose(w, "files");
      await w.click(at(w, ".tree-row", "src"));
      await w.click(at(w, ".tree-row", "parts"));
      await w.click(at(w, ".folder-head button"));
    },
  },
  {
    name: "chat long",
    async go(w) {
      await tell(w, "Bo", LONG);
    },
  },
  {
    name: "chat code",
    async go(w) {
      await tell(w, "Jun", CODE);
      await tell(
        w,
        "boss",
        "Good.\n\nPlease also say on the page that nothing was charged. People write to us because they are afraid of paying twice, and each of those letters takes ten minutes to answer.",
      );
    },
  },
  {
    name: "chat files",
    async go(w) {
      await tell(w, "boss", "These three are from customers, the first is the worst.", {
        attachments: ["a/checkout.svg", "b/checkout.svg", "c/checkout.svg", "orders of the week.csv"],
      });
      await tell(w, "Mei", "Here are all sizes, and the notes to them:", {
        attachments: [
          "d/checkout.svg",
          "e/checkout.svg",
          "notes-on-the-checkout-page-for-small-phones.md",
          "prices.xlsx",
          "terms.pdf",
        ],
      });
    },
  },
  {
    name: "chat decision long",
    async go(w) {
      await tell(
        w,
        "Chen",
        LONG_ASK,
        ask(
          LONG_ASK,
          [
            "North: a neighbour takes it",
            "Quick, and we pay the difference of 1.20 for each parcel ourselves",
            "Local: the customer picks it up at a shop nearby",
          ],
          "A",
        ),
      );
    },
  },
  {
    name: "chat decision note",
    async go(w) {
      const text =
        "Shall the old checkout stay for a week? Whoever has a page open keeps it, and we can go back at once if something is wrong. It costs nothing but a little care.";
      await tell(w, "Lin", text, ask(text, ["Keep it a week", "Take it away"], "A"));
      await w.run(0.4);
      await w.click(w.page.locator(".choice").last());
      await w.click(w.page.locator("textarea.decision-reply").last());
    },
  },
  {
    name: "chat decision answered",
    async go(w) {
      await w.click(at(w, ".choice"));
      await w.click(at(w, ".decision-foot .btn"));
      await w.run(1);
      await tell(w, "Xiaoyu", "Thank you, then the refund page says that nothing is taken off.");
    },
  },
  {
    name: "chat decision answered pointed",
    async go(w) {
      await w.click(at(w, ".choice"));
      await w.click(at(w, ".decision-foot .btn"));
      await w.run(1);
      await w.point(at(w, ".decision.answered > summary"));
    },
  },
  {
    name: "chat decision opened again",
    async go(w) {
      await w.click(at(w, ".choice"));
      await w.click(at(w, ".decision-foot .btn"));
      await w.run(1);
      await w.click(at(w, ".decision.answered summary"));
    },
  },
  {
    name: "chat decision answered in words",
    async go(w) {
      await tell(w, "Lin", LONG_ASK, ask(LONG_ASK, ["North", "Quick", "Local"], "A"));
      await w.run(0.4);
      await w.page
        .locator(".decision-reply")
        .last()
        .fill("North for letters.\n\nFor everything above 2 kg take **Quick**.");
      await w.click(w.page.locator(".decision-foot .btn").last());
      await w.run(1);
      await w.click(w.page.locator(".decision.answered summary").last());
    },
  },
  {
    name: "chat decision answered below",
    async go(w) {
      await tell(w, "Lin", LONG_ASK, ask(LONG_ASK, ["North", "Quick", "Local"], "A"));
      await w.run(0.4);
      await w.page.locator(".decision-reply").last().fill("North for letters, Quick above 2 kg.");
      await w.click(w.page.locator(".decision-foot .btn").last());
      await w.run(1);
    },
  },
  {
    name: "member asks and works on",
    async go(w) {
      await tell(w, "Lin", LONG_ASK, ask(LONG_ASK, ["North", "Quick", "Local"], "A"));
      await choose(w, "members");
    },
  },
  {
    name: "decisions two",
    async go(w) {
      await tell(w, "Lin", LONG_ASK, ask(LONG_ASK, ["North", "Quick", "Local"], "A"));
      await w.run(0.4);
      await w.click(at(w, ".inbox"));
    },
  },
  {
    name: "chat draft",
    async go(w) {
      await at(w, ".composer")
        .locator("input[type=file]")
        .setInputFiles([
          {
            name: "customer.svg",
            mimeType: "image/svg+xml",
            buffer: Buffer.from(
              '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9" fill="#58a"/></svg>',
            ),
          },
          {
            name: "orders of the week, with everything that was sent back.csv",
            mimeType: "text/csv",
            buffer: Buffer.from("a,b"),
          },
        ]);
      const said = w.page.locator(".message:visible", { hasText: "The three parts are on one page" });
      await w.point(said);
      await w.click(said.locator(".actions button").first());
      await w.click(at(w, ".composer textarea"));
      await w.page.keyboard.type("@Mei please take this one first.");
      await w.page.keyboard.press("Shift+Enter");
      await w.page.keyboard.press("Shift+Enter");
      await w.page.keyboard.type("It belongs to #42, and the customer waits for an answer today.");
    },
  },
  {
    name: "chat steps open",
    async go(w) {
      await w.click(w.page.locator(".steps-head:visible").last());
    },
  },
  {
    name: "chat between open",
    async go(w) {
      await w.click(w.page.locator(".rp-foldline:visible").last());
    },
  },
  {
    name: "chat asides open",
    async go(w) {
      await w.click(w.page.locator(".asides summary:visible").last());
    },
  },
  {
    name: "chat away",
    async go(w) {
      await w.point(at(w, ".history"));
      await w.page.mouse.wheel(0, -900);
      await w.run(0.6);
      await tell(w, "Mei", "The way back from payment to address works on a phone now.");
      await tell(w, "Jun", "@boss all nine answers of the bank have a test.", { mentions: ["boss"] });
    },
  },
  {
    name: "chat top",
    async go(w) {
      await w.point(at(w, ".history"));
      for (let n = 0; n < 6; n++) {
        await w.page.mouse.wheel(0, -900);
        await w.run(0.2);
      }
    },
  },
  {
    name: "chat pointed",
    async go(w) {
      await w.point(w.page.locator(".message:visible", { hasText: "The three parts are on one page" }));
    },
  },
  {
    name: "chat chinese",
    async go(w) {
      const text = "退款时手续费由谁承担？银行每次收取 0.30 欧元，金额不大，但每个月大约有两百笔退款。";
      await tell(w, "boss", "手机上的付款按钮还是会被键盘挡住吗？我今天早上试了一次，第二页还是看不到按钮。");
      await tell(
        w,
        "Mei",
        "已经修好了，三部手机都试过（#card-42）。改动有三处：\n\n1. 按钮始终停在键盘上方，不会再被挡住\n2. 返回上一步时，**地址不会丢失**\n3. 送货日期完整显示，不再截断\n\n测试用 `pnpm test checkout` 运行，结果在 `reports/checkout.csv` 里。",
      );
      await tell(w, "Xiaoyu", text, ask(text, ["由店铺承担", "从退款中扣除"], "A"));
    },
  },
  { name: "chat menu", go: (w) => w.click(at(w, ".head-more button")) },
  {
    name: "headquarters menu",
    async go(w) {
      await w.click(at(w, HEADQUARTERS));
      await w.click(at(w, ".head-more button"));
    },
  },
  {
    name: "chat search",
    async go(w) {
      await w.click(at(w, ".head-more button"));
      await w.click(w.page.getByRole("menuitem").first());
    },
  },
  {
    name: "stopped threads",
    async go(w) {
      await w.page.mouse.move(900, 500); // the list holds its order under the pointer
      await w.page.evaluate(() => window.look.stop());
    },
  },
  {
    name: "thread to boss",
    async go(w) {
      await w.page.mouse.move(900, 500); // the list holds its order under the pointer
      await w.page.evaluate(() => window.look.toBoss());
    },
  },
  {
    name: "thread blocked",
    async go(w) {
      await w.page.mouse.move(900, 500); // the list holds its order under the pointer
      await w.page.evaluate(() => window.look.blocked());
    },
  },
  {
    name: "thread with two questions",
    async go(w) {
      await tell(w, "Lin", LONG_ASK, ask(LONG_ASK, ["North", "Quick", "Local"], "A"));
    },
  },
  {
    name: "thread result at work",
    async go(w) {
      await w.page.mouse.move(900, 500); // the list holds its order under the pointer
      await w.page.evaluate(() => window.look.resultAtWork());
    },
  },
  {
    name: "thread done",
    async go(w) {
      await w.click(at(w, '.thread-pane [data-part="closed"] .quiet-line'));
      await w.run(0.6);
      await w.click(at(w, ".finished-row", "Larger buttons"));
    },
  },
  { name: "finished threads", go: (w) => w.click(at(w, '.thread-pane [data-part="closed"] .quiet-line')) },
  {
    name: "finished threads, nothing found",
    async go(w) {
      await w.click(at(w, '.thread-pane [data-part="closed"] .quiet-line'));
      await w.run(0.4);
      await w.page.keyboard.type("zzz");
    },
  },
  ...FILES_SCREENS,
  ...MEMBER_SCREENS,
  ...SETTINGS_SCREENS,
  ...TASK_SCREENS,
];

/** Each begins on the main window and has its length, so that two films stay in step. */
export const MOMENTS = [
  {
    name: "A tab is chosen",
    seconds: 4,
    async go(w) {
      for (const name of ["files", "library", "changes"]) {
        await choose(w, name);
        await w.run(0.7);
      }
    },
  },
  {
    name: "A menu opens and closes",
    seconds: 4,
    async go(w) {
      await w.click(at(w, ".thread-pane .thread-row", "Search feels slow"), { button: "right" });
      await w.run(0.5);
      await w.point(w.page.locator("[role=menu]:popover-open [role=menuitem]").nth(2), 0.6);
      await w.run(0.4);
      await w.page.keyboard.press("Escape");
    },
  },
  {
    name: "A task opens and goes back",
    seconds: 4.5,
    before: tasks,
    async go(w) {
      await w.click(task(w, "Checkout on one page"));
      await w.run(1.4);
      await w.click(task(w, "Checkout on one page"));
    },
  },
  {
    name: "A message is sent, the answer grows",
    seconds: 6,
    async before(w) {
      await w.click(at(w, ".composer textarea"));
    },
    async go(w) {
      for (const key of "Can Bo try it on a phone today?") {
        await w.page.keyboard.type(key);
        await w.run(0.035);
      }
      await w.run(0.3);
      await w.page.keyboard.press("Enter");
    },
  },
  {
    name: "A member goes to work",
    seconds: 4.5,
    async go(w) {
      const step = (...args) => w.page.evaluate((a) => window.look.step(...a), ["Fang", ...args]);
      await w.run(0.6);
      await step("read", "src/checkout/OrderTotal.tsx");
      await w.run(1.4);
      await step("edit", "src/checkout/OrderTotal.tsx");
    },
  },
  {
    name: "Another thread",
    seconds: 4,
    async go(w) {
      await w.click(at(w, ".thread-pane .thread-row", "Search feels slow"));
      await w.run(1);
      await w.click(at(w, ".thread-pane .thread-row", "Checkout on one page"));
    },
  },
  {
    name: "A decision is answered",
    seconds: 5,
    async go(w) {
      await w.click(w.page.locator(".choice:visible").last());
      await w.run(0.3);
      await w.click(w.page.locator(".choice:visible").first());
      await w.run(0.4);
      await w.click(at(w, ".decision-foot .btn"));
    },
  },
  {
    name: "Messages come in, at the end and further up",
    seconds: 7,
    async before(w) {
      await w.point(at(w, ".history"));
    },
    async go(w) {
      await tell(w, "Mei", "The way back from payment to address works on a phone now.");
      await w.run(1.2);
      await tell(w, "Bo", LONG);
      await w.run(1.5);
      for (let n = 0; n < 30; n++) {
        await w.page.mouse.wheel(0, -20);
        await w.run(1 / 60);
      }
      await w.run(0.4);
      await tell(w, "Jun", "All nine answers of the bank have a test.");
      await w.run(1);
      await tell(w, "Mei", "Then the page is ready to be looked at.");
    },
  },
  {
    name: "Folded lines open and close",
    seconds: 7,
    async go(w) {
      for (const line of [".steps-head:visible", ".asides summary:visible", ".rp-foldline:visible"]) {
        await w.click(w.page.locator(line).last());
        await w.run(0.6);
        await w.click(w.page.locator(line).last());
        await w.run(0.5);
      }
    },
  },
  {
    name: "Up the chat, and down with the button",
    seconds: 4.5,
    async before(w) {
      await w.point(at(w, ".history"));
    },
    async go(w) {
      for (let n = 0; n < 75; n++) {
        await w.page.mouse.wheel(0, -16 * Math.sin((Math.PI * n) / 75) - 1);
        await w.run(1 / 60);
      }
      await w.run(0.5);
      await w.click(at(w, ".jump-latest"));
    },
  },
  {
    name: "Chat picker and fold turned halfway",
    seconds: 5.5,
    async go(w) {
      const box = at(w, ".composer textarea");
      await w.click(box);
      await w.page.keyboard.type("@");
      await w.run(0.45);
      await w.page.keyboard.press("Escape");
      await w.run(0.35);
      await w.page.keyboard.type("Mei ");
      await w.run(0.45);
      const steps = w.page.locator(".steps-head:visible").last();
      await w.click(steps);
      await w.run(0.06);
      await w.click(steps);
      await w.run(0.5);
      const aside = w.page.locator(".asides summary:visible").last();
      await w.click(aside);
      await w.run(0.06);
      await w.click(aside);
    },
  },
  {
    name: "A dialog and its list",
    seconds: 5,
    async before(w) {
      await tasks(w);
      await w.click(task(w, "Checkout on one page"));
      await w.run(0.6);
      await w.click(at(w, ".task-card.is-open > .task-line > .tool"));
      await w.run(0.4);
    },
    async go(w) {
      await w.click(w.page.locator("[role=menu]:popover-open [data-action-id=add-sub]"));
      await w.run(0.6);
      await w.click(w.page.locator("dialog[open] .select-trigger").first());
      await w.run(0.5);
      await w.page.keyboard.press("Escape");
      await w.run(0.5);
      await w.page.keyboard.press("Escape");
    },
  },
  {
    name: "A menu's second list",
    seconds: 3.5,
    async before(w) {
      await tasks(w);
      await w.click(task(w, "Checkout on one page"));
      await w.run(0.6);
    },
    async go(w) {
      await w.click(at(w, ".task-card.is-open > .task-line > .tool"));
      await w.run(0.4);
      await w.point(w.page.locator("[role=menu]:popover-open [aria-haspopup=menu]").first(), 0.3);
      await w.run(0.5);
      await w.point(w.page.locator("[role=menu]:popover-open [data-action-id=add-sub]"), 0.3);
      await w.run(0.4);
      await w.page.keyboard.press("Escape");
    },
  },
  {
    name: "A part folds out and in, then turns halfway",
    seconds: 4.5,
    async before(w) {
      await tasks(w);
    },
    async go(w) {
      const line = w.page.locator(".task-tab:visible .quiet-line").last();
      await w.click(line);
      await w.run(0.6);
      await w.click(line);
      await w.run(0.6);
      await w.click(line);
      await w.run(0.03);
      await w.click(line);
    },
  },
  {
    name: "A switch, tabs in a hurry, a tip",
    seconds: 5,
    async before(w) {
      await panel(w);
    },
    async go(w) {
      for (const name of ["changes", "files", "tasks"]) await tab(w, name).click();
      await w.run(0.05);
      await tab(w, "changes").click();
      await w.run(0.05);
      await tab(w, "files").click();
      await w.run(0.6);
      await w.point(at(w, ".head-more button"));
      await w.run(0.8);
      await w.point(at(w, ".history"));
    },
  },
  ...FILES_MOMENTS,
  ...MEMBER_MOMENTS,
  ...SETTINGS_MOMENTS,
  ...TASK_MOMENTS,
];
