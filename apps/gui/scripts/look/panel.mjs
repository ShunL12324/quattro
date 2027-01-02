// The side panel and its tabs, for the scenes. By stable ids, not by words: scenes run in Chinese too.

/** In a narrow window the right side is folded away at first. */
export async function openPanel(w) {
  const toggle = w.page.locator('.dock-toggle[aria-expanded="false"]:visible');
  if (!(await toggle.count())) return;
  await w.click(toggle.first());
  await w.run(0.6);
}

/** A tab of the panel ("tasks", "changes", "files", "members", "library", "settings"), from "…" when it does not fit. */
export async function openPlace(w, id) {
  await openPanel(w);
  const tab = w.page.locator(`.panel-tabs-row:visible [role=tab][data-v="${id}"]`);
  if (await tab.count()) return w.click(tab.first());
  await w.click(w.page.locator(".panel-tabs-row:visible > .tool"));
  await w.run(0.3);
  return w.click(w.page.locator(`[role=menu]:popover-open [data-action-id="${id}"]`).first());
}
