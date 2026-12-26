// What shoot.mjs takes: the screens as pictures, and the moments of the film. `w` is its window (page, point, click, run).
import { FILES_MOMENTS, FILES_SCREENS } from "./pages-files.mjs";
import { MEMBER_MOMENTS, MEMBER_SCREENS } from "./pages-members.mjs";
import { SETTINGS_MOMENTS, SETTINGS_SCREENS } from "./pages-settings.mjs";
import { TASK_MOMENTS, TASK_SCREENS } from "./pages-tasks.mjs";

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

/** The project's own chat: the card above the threads. */
const HEADQUARTERS = ".hq-card";

export const SCREENS = [
  { name: "main window", go: async () => {} },
  {
    name: "list under the title",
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
    name: "changes list",
    async go(w) {
      await panel(w);
      await w.click(tab(w, "Changes"));
      await w.page.setViewportSize({ width: 1440, height: 1900 });
      await w.run(0.6);
    },
  },
  {
    name: "changes open",
    async go(w) {
      await panel(w);
      await w.click(tab(w, "Changes"));
      await w.page.setViewportSize({ width: 1440, height: 1900 });
      await w.click(at(w, ".change-head"));
      await w.run(0.8);
    },
  },
  {
    name: "finished tasks",
    async go(w) {
      await w.click(at(w, HEADQUARTERS));
      await w.click(at(w, ".tasks-view .quiet-line"));
    },
  },
  {
    name: "dropped tasks",
    async go(w) {
      await panel(w);
      await w.click(w.page.locator(".tasks-view .quiet-line").last());
      await w.page.locator(".tasks-view .task-card").last().scrollIntoViewIfNeeded();
    },
  },
  {
    name: "dropped subtask",
    async go(w) {
      await panel(w);
      await w.click(task(w, "Checkout on one page"));
      await w.click(w.page.locator(".subtask-sec .quiet-line").last());
      await w.click(at(w, ".subtask-sec .task-body", "Let the customer pay in three parts"));
    },
  },
  {
    name: "tasks and project",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".view-switch button"));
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
    name: "member page",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".team-surface .member-summary", "Mei"));
    },
  },
  {
    name: "member who asks",
    async go(w) {
      await panel(w);
      await w.click(at(w, ".team-surface .member-summary", "Xiaoyu"));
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
      await w.click(at(w, ".page-tools button"));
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
      await panel(w);
      await w.click(at(w, ".team-surface .view-head .tool"));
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
      await panel(w);
      await w.click(tab(w, "Knowledge"));
      await w.click(w.page.locator(".library-actions:visible button").last());
      await w.click(at(w, ".menu-item", "Organize"));
      await w.click(at(w, ".collection"));
    },
  },
  {
    name: "document open",
    async go(w) {
      await panel(w);
      await w.click(tab(w, "Knowledge"));
      await w.click(at(w, ".side-dock button", "payment-providers"));
    },
  },
  {
    name: "folders above a file",
    async go(w) {
      await panel(w);
      await w.click(tab(w, "Files"));
      await w.click(at(w, ".tree-row", "src"));
      await w.click(at(w, ".tree-row", "parts"));
      await w.click(at(w, ".folder-head button"));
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
    name: "thread done",
    async go(w) {
      await w.click(at(w, ".thread-pane .quiet-line", "Finished"));
      await w.run(0.6);
      await w.click(at(w, ".finished-row", "Larger buttons"));
    },
  },
  { name: "finished threads", go: (w) => w.click(at(w, ".thread-pane .quiet-line", "Finished")) },
  {
    name: "finished threads, nothing found",
    async go(w) {
      await w.click(at(w, ".thread-pane .quiet-line", "Finished"));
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
  {
    name: "A dialog and its list",
    seconds: 5,
    async before(w) {
      await panel(w);
      await w.click(task(w, "Checkout on one page"));
      await w.run(0.6);
      await w.click(at(w, ".page-tools button"));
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
      await panel(w);
      await w.click(task(w, "Checkout on one page"));
      await w.run(0.6);
    },
    async go(w) {
      await w.click(at(w, ".page-tools button"));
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
      await panel(w);
    },
    async go(w) {
      const line = w.page.locator(".tasks-view:visible .quiet-line").last();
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
      for (const name of ["Settings", "Commits", "Files"]) await tab(w, name).click();
      await w.run(0.05);
      await tab(w, "Changes").click();
      await w.run(0.05);
      await tab(w, "Knowledge").click();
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
