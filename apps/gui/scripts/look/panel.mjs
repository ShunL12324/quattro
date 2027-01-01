// The side panel's tabs, for the scenes. By stable ids (`data-v`, `data-action-id`), not by words: scenes run in Chinese too.

const TABS = ".panel-tabs:visible [role=tab]";
const MORE = ".panel-tabs-row:visible > .tool";
const entry = (w, id) => w.page.locator(`[role=menu]:popover-open [data-action-id="${id}"]`);

/** A tab is chosen, from "…" when it does not fit. */
export async function chooseTab(w, id) {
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

/** One more view ("members", "tasks", "project") under what is shown. */
export async function together(w, view) {
  await w.click(w.page.locator(MORE).first());
  await w.run(0.4);
  await w.click(entry(w, "together"));
  await w.run(0.4);
  await w.click(entry(w, view).last());
  await w.run(0.5);
}
