// What shoot.mjs takes: the screens as pictures, and the moments of the film. `w` is its window (page, point, click, run).

const at = (w, selector, hasText) => w.page.locator(`${selector}:visible`, hasText && { hasText }).first();
const tab = (w, name) => w.page.locator(".panel-tabs:visible [role=tab]", { hasText: name });
const task = (w, title) => at(w, ".task-card .task-body", title);
/** In a narrow window the right side is folded away at first. */
async function panel(w) {
  const toggle = at(w, ".dock-toggle");
  if ((await toggle.getAttribute("aria-expanded")) === "true") return;
  await w.click(toggle);
  await w.run(0.6);
}

/** The project's own chat: a row of the list, or in the new look the card above it. */
const HEADQUARTERS = ':is(.hq-card, [data-part="main"] .thread-row)';

export const SCREENS = [
  { name: "main window", go: async () => {} },
  {
    name: "list under the title", // (the new look only)
    go: async (w) => {
      await w.page.setViewportSize({ width: 820, height: 700 });
      await w.run(0.5);
      await w.click(w.page.locator(".thread-heading button"));
    },
  },
  { name: "new thread", go: (w) => w.click(at(w, ".thread-pane-head .ib")) },
  {
    name: "log of a failure",
    async go(w) {
      await w.click(at(w, ".turn-failure button", "Open log"));
    },
  },
  {
    name: "task page",
    async go(w) {
      await panel(w);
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
    name: "project settings",
    async go(w) {
      await panel(w);
      await w.click(tab(w, "Settings"));
    },
  },
  {
    name: "paused project",
    async go(w) {
      await w.click(at(w, ".rail-foot .rail-util", "Pause"));
      await w.run(0.6);
      await w.click(w.page.getByRole("menuitem").first());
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
    name: "office",
    async go(w) {
      await w.click(at(w, ".office-row"));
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
    name: "member page",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".team-surface .member-summary", "Mei"));
    },
  },
  {
    name: "settings",
    async go(w) {
      await w.click(at(w, ".rail [aria-label=Settings]"));
    },
  },
  {
    name: "dialog with menu",
    async go(w) {
      await panel(w);
      await w.click(task(w, "Checkout on one page"));
      await w.run(0.6);
      await w.click(at(w, ".subtask-sec-head .tool"));
      await w.run(0.6);
      await w.click(w.page.locator("dialog[open] .select-trigger").first());
    },
  },
  { name: "decisions", go: (w) => w.click(at(w, ".inbox")) },
  { name: "new project", go: (w) => w.page.keyboard.press("Control+n") },
  {
    name: "add member",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".team-surface .section-title .tool"));
    },
  },
  {
    name: "notifications",
    async go(w) {
      await w.click(at(w, ".rail [aria-label=Settings]"));
      await w.run(0.5);
      await w.click(at(w, ".settings-nav button", "Notifications"));
    },
  },
  {
    name: "members overview",
    async go(w) {
      await panel(w);
      await w.click(tab(w, "Settings"));
      await w.run(0.5);
      await w.click(at(w, ".group-settings .btn", "Overview"));
    },
  },
  {
    name: "member settings",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".team-surface .member-summary", "Dawei"));
      await w.run(0.5);
      await w.click(at(w, ".profile-setup-head"));
      await w.run(0.5);
      await w.page.mouse.wheel(0, 900);
    },
  },
];

/** With `--new`: the new look's own screens. */
export const NEW_SCREENS = [
  // the project's own pages, in the place of the chat
  ...["files", "commits", "knowledge", "settings"].map((name, i) => ({
    name: `project page ${name}`,
    go: (w) => w.click(w.page.locator(".places button").nth(i)),
  })),
  { name: "empty chat", go: (w) => w.click(at(w, ".rail button", "Garden planner")) },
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
    name: "settings new look",
    async go(w) {
      await w.page.keyboard.press("Control+,");
      await w.run(0.5);
      const look = w.page.locator(".settings-dialog .toggle, .settings-dialog [role=switch]").last();
      await w.click(look);
      await w.run(0.3);
      await w.click(look);
    },
  },
  { name: "thread", go: panel },
  {
    name: "thread unfolded",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".rp-goal"));
      await w.run(0.5);
      await w.click(at(w, ".rp-foldline", "finished"));
      await w.run(0.5);
      await w.click(at(w, ".rp-row.is-done", "Keep what was typed"));
    },
  },
  {
    name: "thread goal changed",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".rp-goalline .tool"));
    },
  },
  {
    name: "thread without goal",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".rp-goalline .tool"));
      await at(w, ".rp-edit textarea").fill("");
      await w.click(at(w, ".rp-edit .btn.primary"));
    },
  },
  {
    name: "thread file",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".rp-file", "CheckoutForm.tsx"));
    },
  },
  {
    name: "thread step",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".rp-row", "Tests for declined"));
    },
  },
  {
    name: "step page",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".rp-row", "Tests for declined"));
      await w.click(w.page.locator(".rp-open").first());
    },
  },
  {
    name: "talk unfolded",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".rp-talk > button", "5 messages"));
    },
  },
  {
    name: "headquarters",
    async go(w) {
      await w.click(at(w, HEADQUARTERS));
      await panel(w);
    },
  },
  {
    name: "thread step failed",
    async go(w) {
      await w.click(at(w, ".thread-pane .thread-row", "Shop in Dutch"));
      await panel(w);
      await w.page.mouse.move(900, 500); // the list holds its order under the pointer
      await w.page.evaluate(() => window.look.helperFailed());
    },
  },
  ...["thread to boss", "thread to boss read"].map((name, read) => ({
    name,
    async go(w) {
      const away = () => w.page.mouse.move(900, 500); // the list holds its order under the pointer
      await panel(w);
      await away();
      await w.page.evaluate(() => window.look.toBoss());
      if (read) {
        await w.run(0.6); // its row glides up first
        await w.click(at(w, ".thread-pane .thread-row", "Shop in Dutch"));
        await away();
      }
    },
  })),
  ...[
    ["thread done", "Larger buttons"],
    ["thread failed", "What do people search"],
    ["thread without steps", "Search feels slow"],
  ].map(([name, title]) => ({
    name,
    async go(w) {
      await w.click(at(w, ".thread-pane .thread-row", title));
      await panel(w);
    },
  })),
];

/** Each begins on the main window and has its length, so that two films stay in step. */
export const MOMENTS = [
  {
    name: "A tab is chosen",
    seconds: 4,
    async go(w) {
      for (const name of ["Changes", "Knowledge", "Tasks"]) {
        await w.click(tab(w, name));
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
    async go(w) {
      await w.click(task(w, "Checkout on one page"));
      await w.run(1.4);
      await w.click(at(w, ".detail-page .page-head .btn.ghost", "Back"));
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
];
