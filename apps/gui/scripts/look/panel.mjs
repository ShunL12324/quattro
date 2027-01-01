// The side panel's tabs, for the scenes. By stable ids (`data-v`, `data-action-id`), not by words: scenes run in Chinese too.

const TABS = ".panel-tabs:visible [role=tab]";
const MORE = ".panel-tabs-row:visible > .tool";
const entry = (w, id) => w.page.locator(`[role=menu]:popover-open [data-action-id="${id}"]`);

/** The project's members or documents, from its head; in a slim window that is behind the title. */
async function openPlace(w, id) {
  const button = w.page.locator(`.project-places:visible [data-place="${id}"]`);
  if (!(await button.count())) {
    await w.click(w.page.locator(".conversation-title:visible > button").first());
    await w.run(0.4);
  }
  if ((await button.first().getAttribute("aria-pressed")) !== "true") await w.click(button.first());
}

/** A tab is chosen, from "…" when it does not fit. */
export async function chooseTab(w, id) {
  if (id === "members" || id === "library") return openPlace(w, id);
  const back = w.page.locator(".panel-tabs-row:visible:has(.panel-place-name) > .btn");
  if (await back.count()) {
    await w.click(back.first());
    await w.run(0.4);
  }
  const tab = w.page.locator(`${TABS}[data-v="${id}"]`);
  if (await tab.count()) return w.click(tab.first());
  await w.click(w.page.locator(MORE).first());
  await w.run(0.4);
  await w.click(entry(w, id).first());
}

/** The tasks as a list. */
export async function taskList(w) {
  if (!(await w.page.locator(".tasks-tab:visible").count())) await chooseTab(w, "tasks");
  await w.run(0.3);
  const toggle = w.page.locator('.tasks-head:visible [data-v="list"]');
  if (await toggle.count()) {
    await w.click(toggle.first());
    await w.run(0.4);
  }
}

/** One more view ("members", "tasks", a tab of the project) under what is shown. */
export async function together(w, view) {
  await w.click(w.page.locator(MORE).first());
  await w.run(0.4);
  await w.click(entry(w, "together"));
  await w.run(0.4);
  await w.click(entry(w, view).last());
  await w.run(0.5);
}
