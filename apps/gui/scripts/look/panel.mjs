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

/** The tasks as a list, with its stages unfolded. */
export async function taskList(w) {
  if (!(await w.page.locator(".tasks-tab:visible").count())) await chooseTab(w, "tasks");
  await w.run(0.3);
  await w.click(w.page.locator('.tasks-head:visible [data-v="list"]').first());
  await w.run(0.4);
  const folded = w.page.locator('.board-stage-title[aria-expanded="false"]:visible');
  for (let i = 0; i < 6 && (await folded.count()); i++) {
    await w.click(folded.first());
    await w.run(0.3);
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
