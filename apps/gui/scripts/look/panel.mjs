// The places of a project and the thread's tasks, for the scenes. By stable ids (`data-place`, `data-v`), not by words:
// scenes run in Chinese too.

/** One of the project's places ("members", "library", "settings") from its head, in a slim window behind the title; or
 *  "changes", the files the open thread changed, from under its tasks. Each opens in a window. */
export async function openPlace(w, id) {
  if (id === "changes") {
    const toggle = w.page.locator('.dock-toggle[aria-expanded="false"]:visible');
    if (await toggle.count()) {
      await w.click(toggle.first());
      await w.run(0.6);
    }
    return w.click(w.page.locator(".panel > .quiet-line:visible"));
  }
  const button = w.page.locator(`.project-places:visible [data-place="${id}"]`);
  if (!(await button.count())) {
    await w.click(w.page.locator(".conversation-title:visible > button").first());
    await w.run(0.4);
  }
  return w.click(button.first());
}

/** The tasks as a list. */
export async function taskList(w) {
  const toggle = w.page.locator('.tasks-head:visible [data-v="list"]');
  if (await toggle.count()) {
    await w.click(toggle.first());
    await w.run(0.4);
  }
}

/** The changed files of a project, whose own chat has no line for them: by the command palette. */
export async function projectChanges(w) {
  await w.page.keyboard.press("Control+k");
  await w.run(0.4);
  const chinese = await w.page.evaluate(() => document.documentElement.lang.startsWith("zh"));
  await w.page.keyboard.type(chinese ? "改过的文件" : "Changed files");
  await w.run(0.3);
  await w.page.keyboard.press("Enter");
  await w.run(0.6);
}
