// The screens and states the layout check visits. A scenario is { name, run }: `run({ page, L })`
// brings the app into its state and returns findings ({ check, detail, box }). `L(fn, ...args)` calls
// a check from checks.js in the page; selectors are passed as strings and resolved there.
// `threads: true`: visited in a project with some fifteen threads (overlay.mjs).
// Add a scenario here for a new screen, or one that returns a finding when something moves
// (a scroll anchor, a press) for a regression.

import { THREAD_IDS } from "./overlay.mjs";
import { atRest } from "./still.mjs";

// every scenario also sweeps its buttons for ink that touches the button's edge (lib button-padding)
const all = (root) => [
  ["overflow", root],
  ["overlap", root],
  ["padded", `${root} :is(.btn, .tool, button:not(.chat-link))`],
];
// the row heights of design/css/tokens.css: --regular, --panel-row, --row, --row-tall (a row with a
// summary and a byline, the library's documents)
const ROW_SCALE = [32, 36, 44, 76];

/** Runs a list of [check, selector, ...args] over the page and returns their findings. */
async function checks(page, list) {
  const found = await page.evaluate((list) => {
    const out = [];
    const pick = (sel) => [...document.querySelectorAll(sel)].filter(window.__layout.visible);
    for (const [check, sel, ...args] of list) {
      const els = pick(sel);
      if (check === "overflow" || check === "overlap") for (const el of els) out.push(...window.__layout[check](el));
      else out.push(...window.__layout[check](els, ...args));
    }
    return out;
  }, list);
  return confirmPadding(page, found);
}

/** Keeps a "button padding" finding only when the button paints its own plate at rest or under
 *  the pointer (a row button may hand its hover fill to a padded parent). */
async function confirmPadding(page, found) {
  const out = [];
  for (const f of found) {
    if (f.pad === undefined) {
      out.push(f);
      continue;
    }
    const sel = `[data-layout-pad="${f.pad}"]`;
    const paints = () => page.evaluate((sel) => window.__layout.painted(document.querySelector(sel)), sel);
    let hit = await paints();
    if (!hit) {
      await page.hover(sel, { timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(150);
      hit = await paints();
      // capture the crop while the fill shows
      if (hit) {
        const { x, y, width, height } = f.box;
        const clip = { x: Math.max(0, x), y: Math.max(0, y), width, height };
        f.png = await page.screenshot({ clip }).catch(() => null);
      }
      await page.mouse.move(2, 2);
    }
    delete f.pad;
    if (hit) out.push(f);
  }
  return out;
}

/** A tab of the side panel is chosen. */
const view = async (page, name) => {
  if (name === "members" || name === "library") return projectPlace(page, name);
  const back = page.locator(".panel-tabs-row:visible:has(.panel-place-name) > .btn");
  if (await back.count()) {
    await back.click();
    await page.waitForTimeout(350);
  }
  // (in a small window the panel may be folded away, also by the way back)
  const folded = page.locator('.dock-toggle[aria-expanded="false"]:visible');
  if (await folded.count()) {
    await folded.click();
    await page.waitForTimeout(400);
  }
  await place(page, name);
};

/** The project's members or documents, from its head; in a slim window that is behind the title. */
const projectPlace = async (page, id) => {
  const button = page.locator(`.project-places:visible [data-place="${id}"]`);
  if (!(await button.count())) {
    await page.locator(".conversation-title:visible > button").click();
    await page.waitForTimeout(300);
  }
  if ((await button.first().getAttribute("aria-pressed")) !== "true") await button.first().click();
  await page.waitForTimeout(350);
};

/** A tab of the side panel by its id, from "…" when it does not fit. */
const place = async (page, id) => {
  const shown = page.locator(`.panel-tabs:visible [role=tab][data-v="${id}"]`);
  if (await shown.count()) await shown.first().click();
  else {
    await page.locator(".panel-tabs-row:visible > .tool").click();
    await page.locator(`[role=menu]:popover-open [data-action-id="${id}"]`).first().click();
  }
  await page.waitForTimeout(350);
};

/** The tasks as "list" or as "map". */
const tasksAs = async (page, what) => {
  if (!(await page.locator(".tasks-tab:visible").count())) await view(page, "tasks");
  await page.locator(`.tasks-head:visible [data-v="${what}"]`).click();
  await page.waitForTimeout(350);
};

/** The step with the members under the tasks; after it the panel shows one view again. */
const withMembers = (run) => async (on) => {
  const { page } = on;
  await view(page, "tasks");
  await page.locator(".panel-tabs-row:visible > .tool").click();
  await page.locator('[role=menu]:popover-open [data-action-id="together"]').click();
  await page.locator('[role=menu]:popover-open [data-action-id="members"]').last().click();
  await page.waitForTimeout(350);
  try {
    return await run(on);
  } finally {
    await view(page, "tasks");
  }
};

const TABS = { 改动: "changes", 文件: "files", 知识: "library", 设置: "settings" };
/** The list of the tasks, or a tab of the project, in the side panel. */
const tab = async (page, label) => {
  if (label === "任务") return tasksAs(page, "list");
  await view(page, TABS[label]);
};

/**
 * The header row under the window buttons with the side panel open, in a narrowing window: nothing in it may
 * lie on another. The buttons are only there in the app: stand-ins with their markup take their place.
 */
async function narrowHeader({ page, snap }) {
  const out = [];
  const was = page.viewportSize();
  for (const width of [1400, 1100, 1041, 1040, 1000, 841, 840, 800]) {
    await page.setViewportSize({ width, height: was.height });
    await page.waitForTimeout(500);
    if (!(await page.locator(".side-dock .panel:visible").count())) {
      await page.locator(".dock-toggle").click();
      await page.waitForTimeout(400);
    }
    const found = await page.evaluate((width) => {
      const L = window.__layout;
      document.querySelector(".desktop").classList.add("has-caption");
      if (!document.querySelector(".windows"))
        document
          .querySelector(".titlebar")
          .insertAdjacentHTML(
            "beforeend",
            `<div class="win-btns windows">${'<button class="ib"></button>'.repeat(3)}</div>`,
          );
      const parts = [
        ...document.querySelectorAll(
          ".windows .ib, .dock-toggle, .chat-pane > .group-head :is(h2, button), .panel-tabs-row [role=tab], .panel-tabs-row > .tool",
        ),
      ].filter(L.visible);
      const out = [];
      parts.forEach((a, i) =>
        parts.slice(i + 1).forEach((b) => {
          if (a.contains(b) || b.contains(a)) return;
          const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
          const w = Math.min(p.right, q.right) - Math.max(p.left, q.left);
          const h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
          if (w <= 1 || h <= 1) return;
          const name = (el) => `${el.tagName.toLowerCase()}.${el.className} "${el.ariaLabel ?? el.textContent}"`;
          const x = Math.min(p.left, q.left) - 40;
          const box = { x, y: 0, width: Math.max(p.right, q.right) + 40 - x, height: 64 };
          out.push({ check: "header", detail: `at ${width} px ${name(a)} lies on ${name(b)}`, box });
        }),
      );
      return out;
    }, width);
    out.push(...(await snap(found)));
  }
  await page.evaluate(() => {
    document.querySelector(".desktop").classList.remove("has-caption");
    document.querySelector(".windows")?.remove();
  });
  await page.setViewportSize(was);
  await page.waitForTimeout(500);
  return out;
}

const threadRow = (page, title) => page.locator(".thread-pane .thread-row").filter({ hasText: title }).first();

/** What members said to each other is folded into one line: looks up the conversation for `wanted`, and opens them. */
const openTalk = async (page, wanted) => {
  const history = page.locator(".history:visible").first();
  await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
  for (let step = 0; step < 20; step++) {
    await page.waitForTimeout(150);
    const closed = page.locator('.rp-talk:visible .rp-foldline[aria-expanded="false"]');
    while (await closed.count()) {
      await closed.last().evaluate((line) => line.click());
      await page.waitForTimeout(100);
    }
    if (await wanted.count()) return;
    await history.evaluate((el) => (el.scrollTop -= el.clientHeight * 0.7));
  }
};

/** Opens a thread from the overview. By keyboard: it may be scrolled out of sight. */
const openThread = (thread) => thread.press("Enter");

/** Back to the overview: the Main thread's row over the threads, or in the list under the title. */
const openMain = async (page) => {
  if (!(await page.locator(".thread-pane:visible").count())) await page.locator(".thread-heading > button").click();
  await page.locator(":is(.thread-pane, .thread-pop) .hq-card:visible").first().click();
};

/** Overview -> thread plan (with branch fold/reopen) -> back -> project switches. */
const spaceNames = async ({ page, snap }) => {
  const out = [];
  const fail = (detail) => out.push({ check: "space", detail });
  await tasksAs(page, "map");
  const overview = page.locator(".flat-overview:visible, [data-flat-view='overview']:visible").first();
  await overview.waitFor();
  const threads = overview.locator("[data-flat-thread]:visible");
  await threads.first().waitFor();
  await page.waitForTimeout(350);
  out.push(...(await snap(await checks(page, all(".side-dock .panel")))));

  // Click a real thread row (not Main thread) and verify the chat header and 2D thread plan match.
  const firstThread = overview
    .locator(
      `[data-flat-thread][data-thread-id="${THREAD_IDS.needs}"]:visible, [data-flat-thread][data-thread-id="${THREAD_IDS.busy}"]:visible`,
    )
    .first();
  const title = await firstThread.evaluate(
    (el) =>
      el.getAttribute("data-full-title") ??
      el.getAttribute("aria-description") ??
      (el.querySelector("b, strong, [data-flat-title]") ?? el).textContent?.trim() ??
      "",
  );
  await openThread(firstThread);
  await page.waitForTimeout(350);
  await tasksAs(page, "map");
  const plan = page.locator(".flat-plan:visible, [data-flat-view='plan']:visible").first();
  await plan.waitFor();
  await page.waitForTimeout(350);
  const head = await page.locator(".group-head:visible h2").innerText();
  if (title && !head.includes(title)) fail(`"${title}" in the overview opens "${head}"`);
  out.push(...(await snap(await checks(page, all(".side-dock .panel")))));

  // Return to overview via the Main thread, then open the busy 12-task thread.
  await openMain(page);
  await overview.waitFor();
  await page.waitForTimeout(250);
  const busy = overview.locator(`[data-flat-thread][data-thread-id="${THREAD_IDS.busy}"]:visible`).first();
  if (await busy.count()) {
    await openThread(busy);
    await page.waitForTimeout(350);
    await tasksAs(page, "map");
    await plan.waitFor();
    await page.waitForTimeout(300);
    out.push(...(await snap(await checks(page, all(".side-dock .panel")))));
    // Finished tasks are not on the plain map: only the goal counts them. The crystal one says how many it leaves out.
    const [done, total] = (await plan.locator("[data-flat-sum]").innerText()).match(/\d+/g).map(Number);
    const shown = await plan.locator("[data-flat-task]").count();
    const crystal = (await plan.getAttribute("data-map-look")) === "crystal";
    const more = (await plan.locator(".cm-more").allInnerTexts()).flatMap((text) => text.match(/\d+/g) ?? []);
    const wanted = crystal ? total - more.reduce((sum, count) => sum + Number(count), 0) : total - done;
    if (!(done > 0) || total !== 12 || shown !== wanted)
      fail(`the busy thread shows ${shown} tasks, with ${done} of ${total} done`);
    await openMain(page);
    await overview.waitFor();
  }

  // A long plan with few branches: its goal is there, and says how much is left.
  const long = overview.locator(`[data-flat-thread][data-thread-id="${THREAD_IDS.long}"]:visible`).first();
  if (await long.count()) {
    await openThread(long);
    await page.waitForTimeout(350);
    await tasksAs(page, "map");
    await plan.waitFor();
    await page.waitForTimeout(300);
    const sum = await plan.locator("[data-flat-sum]").innerText();
    if (!/6.*19.*13/s.test(sum)) fail(`the long thread says "${sum}"`);
    if (!(await plan.locator("[data-flat-goal]").count())) fail("the long thread has no goal");
    out.push(...(await snap(await checks(page, all(".side-dock .panel")))));
    await openMain(page);
    await overview.waitFor();
  }

  // Open the large 22-task thread to verify oversized canvas viewport layout and drag-on-task click suppression.
  const large = overview.locator(`[data-flat-thread][data-thread-id="${THREAD_IDS.large}"]:visible`).first();
  if (await large.count()) {
    await openThread(large);
    await page.waitForTimeout(350);
    await tasksAs(page, "map");
    await plan.waitFor();
    await page.waitForTimeout(300);
    out.push(...(await snap(await checks(page, all(".side-dock .panel")))));
    // Zoom in once so the large map exceeds the viewport in both normal and tall members-alone layouts before testing drag-on-task panning.
    const largeVp = plan.locator("[data-canvas-viewport]").first();
    await largeVp.focus();
    await page.keyboard.press("=");
    await page.waitForTimeout(120);
    const box = await plan.evaluate((root) => {
      const vp = root.querySelector("[data-canvas-viewport]");
      if (!vp) return null;
      const vr = vp.getBoundingClientRect();
      for (const el of vp.querySelectorAll("[data-flat-task] .fp-task-btn")) {
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (
          r.width >= 8 &&
          r.height >= 8 &&
          cx >= vr.left + 4 &&
          cx <= vr.right - 4 &&
          cy >= vr.top + 4 &&
          cy <= vr.bottom - 4
        ) {
          return { x: r.left, y: r.top, width: r.width, height: r.height };
        }
      }
      return null;
    });
    if (box) {
      const beforePan = await largeVp.evaluate(
        (el) => `${el.getAttribute("data-pan-x")},${el.getAttribute("data-pan-y")}`,
      );
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 - 44, box.y + box.height / 2 - 28, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(200);
      const afterPan = await largeVp.evaluate(
        (el) => `${el.getAttribute("data-pan-x")},${el.getAttribute("data-pan-y")}`,
      );
      if (afterPan === beforePan) fail("dragging on a task card in the large map did not pan");
      if (await plan.locator("[data-flat-detail]:visible").count())
        fail("dragging on a task card accidentally opened task details");
    }
    await openMain(page);
    await overview.waitFor();
  }

  // Switch to another project and back twice: no thread column stays behind.
  const here = await page.locator(".rail .group-row.selected").getAttribute("data-group");
  for (let round = 0; round < 2; round++) {
    await page.locator(`.rail .group-row:not([data-group="${here}"])`).first().click();
    await page.waitForTimeout(300);
    await page.locator(`.rail .group-row[data-group="${here}"]`).click();
    await page.waitForTimeout(300);
    const columns = await page.locator(".thread-pane").count();
    if (columns !== 1) {
      fail(`${columns} thread columns after another project`);
      break;
    }
  }
  return out;
};

/** Overview, idle plans, reduced motion, and hidden panel draw zero ongoing animations or rAF loops. */
const spaceAtRest = async ({ page }) => {
  const out = [];
  const root = ".side-dock .panel";
  const fail = async (detail) => {
    const shown = page.locator(`${root}:visible`);
    const box = (await shown.count()) ? await shown.first().boundingBox() : null;
    out.push({ check: "at rest", detail, box });
  };
  const motion = (value) => page.evaluate((value) => (document.documentElement.dataset.motion = value), value);
  await motion("full");
  await tasksAs(page, "map");
  const overview = page.locator(".flat-overview:visible, [data-flat-view='overview']:visible").first();
  await overview.waitFor();
  for (const line of await atRest(page, root, 1500)) await fail(`overview at rest, ${line}`);

  // All-done idle thread has no live actors and must stay completely still at full motion.
  await overview.locator(".quiet-line").click();
  const idleRow = overview.locator(`[data-flat-thread][data-thread-id="${THREAD_IDS.idle}"]:visible`).first();
  if (await idleRow.count()) {
    await openThread(idleRow);
    await page.waitForTimeout(350);
    await tasksAs(page, "map");
    await page.locator(".flat-plan:visible, [data-flat-view='plan']:visible").first().waitFor();
    for (const line of await atRest(page, root)) await fail(`idle thread plan at rest, ${line}`);
    await openMain(page);
    await overview.waitFor();
  }

  // Busy thread with live 3D actors must pause completely under reduced motion and when the panel is hidden.
  await openThread(
    overview
      .locator(
        `[data-flat-thread][data-thread-id="${THREAD_IDS.busy}"]:visible, [data-flat-thread][data-thread-id="${THREAD_IDS.needs}"]:visible`,
      )
      .first(),
  );
  await page.waitForTimeout(350);
  await tasksAs(page, "map");
  await page.locator(".flat-plan:visible, [data-flat-view='plan']:visible").first().waitFor();

  await motion("reduce");
  // Chat virtualizer's reconcileScroll runs for ~5s after switching threads before settling.
  for (const line of await atRest(page, root, 5200)) await fail(`with motion reduced, ${line}`);

  await motion("full");
  const toggle = page.locator(".dock-toggle:visible").first();
  await toggle.click();
  await page.locator(".desktop.no-panel").waitFor();
  for (const line of await atRest(page, root, 500)) await fail(`while panel is hidden, ${line}`);
  await toggle.click();
  await page.locator(`${root}:visible`).first().waitFor();
  return out;
};

// the two groups of the thread list whose names and lines may wrap
const TELLS = ':is([data-part="needs"], [data-part="result"]) *';

/** Rows in those groups: 48 px with one line each, and only whole lines more (20 px a name's, 16 px a text's). */
const tellingRows = (page) =>
  page.evaluate((tells) => {
    const lines = (el) => (el ? Math.round(el.offsetHeight / parseFloat(getComputedStyle(el).lineHeight)) : 0);
    return [...document.querySelectorAll(`.thread-row:is(${tells})`)].filter(window.__layout.visible).flatMap((row) => {
      const name = lines(row.querySelector(".thread-title"));
      const text = lines(row.querySelector(".thread-preview > .clip"));
      const want = 48 + 20 * (name - 1) + 16 * (Math.max(text, 1) - 1);
      const is = Math.round(row.offsetHeight);
      return name <= 3 && text <= 3 && is === want
        ? []
        : [`"${row.textContent.slice(0, 24)}" is ${is} px with ${name} + ${text} lines, not ${want}`];
    });
  }, TELLS);

export const SCENARIOS = [
  {
    // projects | threads | chat: the main thread, the open threads, and one line for the closed ones
    name: "threads: the column",
    threads: true,
    run: async ({ page, snap }) => {
      const out = [];
      const fail = (detail) => out.push({ check: "threads", detail });
      const list = [
        ...all(".thread-pane"),
        ...all(".chat-pane > .group-head"),
        // one height everywhere but under "Need you" and "New result", where a row tells all it has to say
        ["rowHeights", `.thread-row:not(${TELLS})`, [48]],
        ["edges", ".thread-top", "right", ["time"], "times"],
      ];
      out.push(...(await snap(await checks(page, list))));
      const rows = page.locator(".thread-pane .thread-row");
      for (const line of await tellingRows(page)) fail(line);
      // (every open one, also those at rest; the closed one is behind its line)
      if ((await rows.count()) !== 7) fail(`${await rows.count()} rows, not 7`);
      if (await page.locator(".rail .thread-row").count()) fail("a thread is in the projects' list");

      // the open thread is named in the header, and takes the row's plate
      await threadRow(page, "合并被挡住时").click();
      await page.waitForTimeout(500);
      const [head, chosen] = await page.evaluate(() => {
        const seen = (sel) => [...document.querySelectorAll(sel)].find(window.__layout.visible);
        return [seen(".group-head h2")?.textContent, seen(".thread-row.selected")?.textContent];
      });
      for (const [what, text] of Object.entries({ header: head, row: chosen }))
        if (!text?.includes("合并被挡住时")) fail(`the ${what} does not name the open thread: ${text}`);
      out.push(...(await snap(await checks(page, list))));

      // the list is one Tab stop, on the open thread; the arrows move it, Tab and Shift+Tab leave it
      const stops = () => page.locator(".thread-pane .thread-row[tabindex='0']");
      if (
        (await stops().count()) !== 1 ||
        !(await stops()
          .first()
          .evaluate((r) => r.matches(".selected")))
      )
        fail(`${await stops().count()} Tab stops in the thread list, not 1 on the open thread`);
      else {
        await stops().first().focus();
        await page.keyboard.press("ArrowDown");
        const moved = await page.evaluate(() => document.activeElement?.matches(".thread-row:not(.selected)"));
        if (!moved || (await stops().count()) !== 1) fail("ArrowDown does not move the one Tab stop");
        for (const key of ["Tab", "Shift+Tab"]) {
          await stops().first().focus();
          await page.keyboard.press(key);
          if (await page.evaluate(() => !!document.activeElement?.closest(".thread-pane .thread-row")))
            fail(`${key} stays in the thread list`);
        }
      }

      await rows.first().click();
      await page.waitForTimeout(400);
      return out;
    },
  },
  // (at full height, and with the members under it)
  { name: "tasks: the map", threads: "tasks", run: spaceNames },
  { name: "tasks: the map, members under it", threads: "tasks", run: withMembers(spaceNames) },
  { name: "tasks: the map at rest", threads: "tasks", run: spaceAtRest },
  { name: "tasks: the map at rest, members under it", threads: "tasks", run: withMembers(spaceAtRest) },
  {
    // where a thread is the task: its goal, state, owner and steps over the chat, and a sentence moved away
    name: "threads: tasks",
    threads: "tasks",
    run: async ({ page, snap }) => {
      const out = [];
      const fail = (detail) => out.push({ check: "threads", detail });
      // a narrow window has the list under the title
      const go = async (id) => {
        if (!(await page.locator(".thread-pane").count())) await page.locator(".thread-heading > button").click();
        await page.locator(`:is(.thread-pane, .thread-pop) .thread-row[data-group="${id}"]`).click();
        await page.waitForTimeout(500);
      };
      await go(THREAD_IDS.needs);
      out.push(...(await snap(await checks(page, [...all(".chat-pane > .group-head"), ...all(".thread-pane")]))));
      await go(THREAD_IDS.still);
      if (!(await page.locator(".moved-link:visible").count())) fail("the moved sentence does not say where it is");
      await page.locator(".moved:visible button").last().click();
      await page.waitForTimeout(300);
      out.push(...(await snap(await checks(page, all(".action-pop")))));
      await page.keyboard.press("Escape");
      return out;
    },
  },
  {
    // a thread's life: not begun yet, asked about before it is done, and done
    name: "threads: begin and finish",
    threads: true,
    run: async ({ page, snap }) => {
      const out = [];
      const fail = (detail) => out.push({ check: "threads", detail });
      const rows = page.locator(".thread-pane .thread-row");
      const before = await rows.count();
      await page.locator(".thread-pane-head .ib").click();
      await page.waitForTimeout(500);
      if ((await rows.count()) !== before + 1) fail("the new thread is not in the column");
      if (!(await page.evaluate(() => document.activeElement?.matches(".composer textarea"))))
        fail("the new thread's composer has no caret");
      out.push(...(await snap(await checks(page, [...all(".new-thread"), ...all(".thread-pane")]))));

      await threadRow(page, "合并被挡住时").click();
      await page.waitForTimeout(500);
      if ((await rows.count()) !== before) fail("a new thread left blank stays in the column");
      await threadRow(page, "合并被挡住时").click({ button: "right" });
      await page.locator(".action-pop:popover-open").getByText("关闭").click();
      await page.waitForTimeout(400);
      if ((await page.locator("dialog[open] .confirm-line").count()) !== 4) fail("closing does not say what is open");
      const cut = await page.locator("dialog[open] .modal-title h2").evaluate((h) => h.scrollWidth > h.clientWidth);
      if (cut) fail("the confirmation's title is cut off");
      out.push(...(await snap(await checks(page, all("dialog[open]")))));
      await page.locator("dialog[open] .btn.ghost").click();
      await page.waitForTimeout(300);

      // split off a sentence; and where one was split off before
      await threadRow(page, "升级到一半断网").click();
      await page.waitForTimeout(500);
      if (!(await page.locator(".fork-link:visible").count())) fail("the thread split off a message is not under it");
      out.push(...(await snap(await checks(page, all(".stream")))));
      await page.locator(".message.own:visible").first().hover();
      await page.locator(".message.own:visible").first().getByRole("button", { name: "从这条消息新建 thread" }).click();
      await page.waitForTimeout(500);
      if (!(await page.locator(".fork-said:visible").count())) fail("the new thread does not show the sentence");
      out.push(...(await snap(await checks(page, all(".new-thread")))));
      await threadRow(page, "升级包的签名").click();
      await page.waitForTimeout(500);
      out.push(...(await snap(await checks(page, all(".chat-pane > .group-head")))));
      await threadRow(page, "升级包的签名").click({ button: "right" });
      await page.waitForTimeout(300);
      if (!(await page.locator('.action-pop:popover-open [data-action-id="origin"]').count()))
        fail("no way back to where it was split off");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);

      await page.locator('[data-part="closed"]:visible .quiet-line').click();
      await page.waitForTimeout(400);
      out.push(...(await snap(await checks(page, all("dialog[open]")))));
      await page.locator("dialog[open] .finished-row").filter({ hasText: "每件事用自己的分支" }).click();
      await page.waitForTimeout(500);
      out.push(...(await snap(await checks(page, all(".closed-thread")))));
      await page.locator(".closed-thread .btn:visible").first().click();
      await page.waitForTimeout(400);
      if (!(await page.locator(".hq-card").getAttribute("aria-current")))
        fail("the closed thread does not lead back to the main thread");

      // a merged closed thread hides Reopen and links straight to the thread it goes on in
      await page.locator('[data-part="closed"]:visible .quiet-line').click();
      await page.waitForTimeout(400);
      await page.locator("dialog[open] .finished-row").filter({ hasText: "掉线后自动重连" }).click();
      await page.waitForTimeout(500);
      if ((await page.locator(".closed-thread .btn:visible").count()) !== 1)
        fail("a merged closed thread must show only the target link, without Reopen");
      out.push(...(await snap(await checks(page, all(".closed-thread")))));
      await page.locator(".closed-thread .btn:visible").first().click();
      await page.waitForTimeout(400);
      if (!(await page.locator(".group-head:visible h2").innerText()).includes("A thread with a long English title"))
        fail("clicking the merged link did not open the target thread");
      return out;
    },
  },
  {
    // a project nobody has begun a thread in: the column is there from the first frame, with main in it
    name: "threads: only main",
    run: async ({ page, snap }) => {
      const out = [];
      const fail = (detail) => out.push({ check: "only main", detail });
      const rows = page.locator(".thread-pane .thread-row");
      const hq = page.locator(".thread-pane .hq-card");
      if ((await rows.count()) || (await hq.getAttribute("aria-current")) !== "page")
        fail(`the main thread is not alone and chosen: ${await rows.count()} threads`);
      if (!(await page.locator(".group-head:visible h2").innerText()).startsWith("主线"))
        fail("the header is not that of the main thread");
      out.push(...(await snap(await checks(page, [...all(".thread-pane"), ...all(".chat-pane > .group-head")]))));

      // the first thread takes the hint's place; left blank, it brings it back
      await page.locator(".thread-first .btn").click();
      await page.waitForTimeout(400);
      if ((await rows.count()) !== 1 || (await page.locator(".thread-first").count()))
        fail("the hint stays beside a thread");
      await hq.click();
      await page.waitForTimeout(400);
      if (!(await page.locator(".thread-first").count())) fail("a thread left blank takes the hint away");

      // loaded again: nothing moves once the projects are there, with or without threads allowed: the column is
      // there in every project
      for (const threads of [true, false]) {
        const other = await page.context().newPage();
        if (!threads)
          await other.route(/\/api\/groups(\/\d+)?(\?|$)/, async (route) => {
            const res = await route.fetch();
            const json = await res.json();
            for (const g of Array.isArray(json) ? json : [json.group ?? json]) g.threads = false;
            await route.fulfill({ response: res, json });
          });
        await other.addInitScript(() => {
          window.__frames = [];
          const look = () => {
            const box = (sel) => document.querySelector(sel)?.getBoundingClientRect();
            const [rail, chat] = [box(".rail"), box(".chat-pane .group-head")];
            if (rail && chat) {
              const now = `${!!box(".thread-pane")} ${Math.round(rail.width)} ${Math.round(chat.left)}`;
              if (window.__frames.at(-1) !== now) window.__frames.push(now);
            }
            requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        });
        await other.setViewportSize(page.viewportSize());
        await other.goto(page.url());
        await other.locator(".composer:visible").first().waitFor();
        await other.waitForTimeout(600);
        const frames = await other.evaluate(() => window.__frames);
        if (frames.length !== 1) fail(`the frame moves while the app opens: ${frames.join(" → ")}`);
        if (!frames.at(-1)?.startsWith("true")) fail(`threads ${threads}: ${frames.at(-1)}`);
        await other.close();
      }
      return out;
    },
  },
  {
    // as the window narrows the projects fold, then the side panel, then the column; the chat keeps its room
    name: "threads: what gives way",
    threads: true,
    run: async ({ page, snap }) => {
      const out = [];
      const was = page.viewportSize();
      for (const [width, icons, panel, column] of [
        [1400, 0, 1, 1],
        [1320, 1, 1, 1],
        [1100, 1, 1, 1],
        [1041, 1, 1, 1],
        [1040, 1, 0, 1],
        [841, 1, 0, 1],
        [840, 1, 0, 0],
        [1400, 0, 1, 1],
      ]) {
        await page.setViewportSize({ width, height: was.height });
        await page.waitForTimeout(700);
        const got = await page.evaluate(() => {
          const L = window.__layout;
          const on = (sel) => ([...document.querySelectorAll(sel)].some(L.visible) ? 1 : 0);
          const chat = [...document.querySelectorAll(".conversation")].find(L.visible).getBoundingClientRect().width;
          return { state: [on(".desktop.compact"), on(".side-dock .panel"), on(".thread-pane")].join(), chat };
        });
        const want = [icons, panel, column].join();
        if (got.state !== want)
          out.push({ check: "threads", detail: `at ${width} px icons, panel, column are ${got.state}, not ${want}` });
        if (got.chat < 370) out.push({ check: "threads", detail: `at ${width} px the chat has ${got.chat} px` });
        if (width === 840) {
          await page.locator(".thread-heading > button").click();
          await page.waitForTimeout(250);
          out.push(...(await snap(await checks(page, all(".thread-pop:popover-open")))));
          await page.keyboard.press("Escape");
        }
      }
      await page.setViewportSize(was);
      await page.waitForTimeout(500);
      return out;
    },
  },
  {
    // the panel lies over the conversation here, so the header reaches under the window buttons
    name: "threads: narrow header, panel open",
    threads: true,
    run: async (at) => {
      const { page } = at;
      await threadRow(page, "升级包的签名").click();
      await page.waitForTimeout(400);
      const out = await narrowHeader(at);
      // a project with only its main thread beside one with several
      const other = page.locator(".rail .group-row:not(.selected)").first();
      if (!(await other.count())) return [...out, { check: "header", detail: "no second project to look at" }];
      const back = page.locator(".rail .group-row.selected");
      const group = await back.getAttribute("data-group");
      await other.click();
      await page.waitForTimeout(600);
      if (!(await page.locator(".thread-pane:visible .hq-card.selected").count()))
        out.push({ check: "header", detail: "the other project does not show its main thread" });
      out.push(...(await narrowHeader(at)));
      await page.locator(`.rail .group-row[data-group="${group}"]`).click();
      await page.waitForTimeout(400);
      return out;
    },
  },
  {
    name: "narrow header, panel open",
    run: narrowHeader,
  },
  {
    // option A (#622): nothing unfolds; a working row's peek opens beside the list on a hover and
    // moves nothing in it
    name: "members, a working row's peek",
    run: async ({ page, working }) => {
      await view(page, "members");
      if (!(await page.locator(".team-list .member:visible").count())) {
        await page.locator(".team-list .quiet-line:visible").first().click();
        await page.waitForTimeout(300);
      }
      const target = page.locator(".member:visible").filter({ hasText: working }).locator(".member-summary").first();
      await target.scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
      const tops = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".team-list .member")]
            .map((m) => Math.round(m.getBoundingClientRect().top))
            .join(),
        );
      const before = await tops();
      await target.hover();
      await page.waitForTimeout(700);
      const peek = await page.evaluate(() => {
        const p = document.querySelector(".member-peek:popover-open")?.getBoundingClientRect();
        const list = document.querySelector(".team-list")?.getBoundingClientRect();
        return p && list ? { right: p.right, listLeft: list.left } : null;
      });
      const after = await tops();
      await page.mouse.move(2, 2);
      await page.waitForTimeout(250);
      const out = await checks(page, [
        ...all(".side-dock .panel"),
        ["rowHeights", ".member-summary", ROW_SCALE],
        ["iconCentre", ".member-summary"],
      ]);
      if (!peek) out.push({ check: "member peek", detail: "the working row's peek did not open on a hover" });
      else if (peek.right > peek.listLeft + 1)
        out.push({ check: "member peek", detail: `the peek reaches over the list (${peek.right} > ${peek.listLeft})` });
      if (before !== after) out.push({ check: "member peek", detail: "the rows moved while the peek was open" });
      return out;
    },
  },
  {
    name: "members, collapsed",
    run: async ({ page }) => {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
      return checks(page, [
        ...all(".side-dock .panel"),
        ["rowHeights", ".member-summary", ROW_SCALE],
        ["iconCentre", ".member-summary"],
      ]);
    },
  },
  {
    // Every tab's content starts at the same x: the text and icons of its first column (rows
    // draw their hover fill from the tab strip's edge, so their ink sits one row inset in).
    name: "right panel, tasks and tabs share a left edge",
    run: async ({ page, snap }) => {
      const out = [];
      const starts = [];
      for (const label of ["任务", "改动", "文件", "知识", "设置"]) {
        await tab(page, label);
        starts.push(
          await page.evaluate((label) => {
            const L = window.__layout;
            const heads = ".panel-top";
            const strip = [...document.querySelectorAll(heads)].find(L.visible);
            const body = strip.parentElement;
            const s = strip.getBoundingClientRect();
            let min = Infinity;
            let who = "";
            const consider = (el, r) => {
              if (r && r.top > s.bottom && r.width > 0 && r.left < min)
                [min, who] = [r.left, `${el.tagName.toLowerCase()}.${el.className?.baseVal ?? el.className}`];
            };
            const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              if (!n.textContent.trim() || strip.contains(n) || !L.visible(n.parentElement)) continue;
              const r = document.createRange();
              r.selectNodeContents(n);
              consider(
                n.parentElement,
                [...r.getClientRects()].find((x) => x.width > 0),
              );
            }
            for (const svg of body.querySelectorAll("svg"))
              if (L.visible(svg) && !strip.contains(svg)) consider(svg, L.ink(svg));
            const b = body.getBoundingClientRect();
            return {
              label,
              x: min,
              who,
              box: { x: b.left, y: b.top, width: b.width, height: Math.min(b.height, 260) },
            };
          }, label),
        );
        await snap(starts.slice(-1));
        const here = await checks(page, [
          ...all(".panel-col"),
          // (where a link stands under the name, a click anywhere in the line unfolds it)
          [
            "rowHeights",
            ".task-line.linked, .task-line:not(.linked) > .task-body, .document, .file",
            [...ROW_SCALE, 48],
          ],
          ["iconCentre", ".task-body, .document, .file"],
        ]);
        out.push(...(await snap(here)).map((x) => ({ ...x, detail: `${label}: ${x.detail}` })));
      }
      const counts = new Map();
      for (const s of starts) counts.set(Math.round(s.x * 2) / 2, (counts.get(Math.round(s.x * 2) / 2) ?? 0) + 1);
      const most = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      // (where they really stand: the rounded place only groups them, and is up to a quarter of a pixel off)
      const common = starts.find((s) => Math.round(s.x * 2) / 2 === most).x;
      for (const s of starts)
        // (a chevron is narrow in its box: its box is on the edge)
        if (Math.abs(s.x - common) > (s.who.includes("ic-chevron") ? 2 : 0.5))
          out.push({
            check: "left edge",
            detail: `${s.label}: content starts at ${s.x.toFixed(1)}, the other tabs at ${common.toFixed(1)} (${s.who})`,
            box: s.box,
            png: s.png,
          });
      await tab(page, "任务");
      return out;
    },
  },
  {
    // #card-1116: a page hides the panel under it, which may not take along what opens from the panel or the page
    name: "over a page: dialogs, menus, lists",
    run: async ({ page }) => {
      const out = [];
      const wait = (n = 350) => page.waitForTimeout(n);
      const open = page.locator(".detail-page:not([hidden]):not(.leaving)");
      const DIALOG = "dialog[open] .sheet-dialog";
      // really seen: what is at its middle is it, or in it
      const seen = async (sel, what) => {
        await wait();
        const ok = await page.evaluate((sel) => {
          const el = [...document.querySelectorAll(sel)].filter((n) => n.getClientRects().length).pop();
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }, sel);
        if (!ok) out.push({ check: "over a page", detail: `${what} is not seen` });
        return ok;
      };
      const esc = async () => {
        await page.keyboard.press("Escape");
        await wait();
      };
      const menu = async (what, at = open.locator(".page-tools")) => {
        await at.locator("[aria-haspopup=menu]").click();
        await seen(".action-pop:popover-open", what);
      };
      const inMenu = (id) => page.locator(`.action-pop:popover-open [data-action-id="${id}"]`).click();
      const write = async (what) => {
        await page.keyboard.type("q");
        const got = await page.evaluate(
          () => document.activeElement?.closest("dialog[open]") && document.activeElement.value,
        );
        if (!got?.includes("q")) out.push({ check: "over a page", detail: `typing does not reach ${what}` });
      };

      await tab(page, "知识");
      await page.locator(".panel-tab:visible .document", { hasText: ".md" }).first().click();
      const edit = open.locator(".page-tools .btn", { hasText: "编辑" });
      await edit.click();
      if (await seen(DIALOG, "the document's editor")) await write("the document's editor");
      await page
        .locator("dialog[open] .form-foot .ghost")
        .click({ timeout: 2000 })
        .catch(() => esc());
      await menu("the document's menu");
      await inMenu("more");
      if (await seen(DIALOG, "moving a document")) {
        await page.locator("dialog[open] .sheet-dialog .btn", { hasText: "删除" }).click();
        await seen(DIALOG, "the question before a document is deleted");
        await esc();
      }
      await esc();
      // the panel folds away in a narrow window, the page stays
      const size = page.viewportSize();
      if (size.width > 1040) {
        await page.setViewportSize({ width: 1000, height: size.height });
        await wait(600);
        await edit.click();
        await seen(DIALOG, "the document's editor with the panel folded away");
        await page
          .locator("dialog[open] .form-foot .ghost")
          .click({ timeout: 2000 })
          .catch(() => esc());
        await page.setViewportSize(size);
        await wait(600);
      }
      await esc();

      await tab(page, "任务");
      await page.locator('.task-section[data-section="doing"] .task-body:visible').first().click();
      await wait();
      const tools = page.locator(".task-card.is-open > .task-line:visible");
      await menu("the task's menu", tools);
      await page.locator('.action-pop:popover-open [data-action-id="handover"]').hover();
      await seen(".action-pop.is-submenu:popover-open", "handing a task over");
      await esc();
      if (await page.locator(".action-pop:popover-open").count()) await esc();
      await menu("the task's menu", tools);
      await inMenu("add-sub");
      if (await seen(DIALOG, "a new subtask")) {
        await write("a new subtask");
        await page.locator("dialog[open] .select-trigger").first().click();
        await seen(".select-pop:popover-open", "a list in a new subtask");
        await esc();
      }
      await page
        .locator("dialog[open] .form-foot .ghost")
        .click({ timeout: 2000 })
        .catch(() => esc());
      await esc();

      // a member who is not the lead can be dismissed
      await view(page, "members");
      if (!(await page.locator(".team-list:visible .member:not([data-who='lead']) .member-summary").count())) {
        await page.locator(".team-list:visible .quiet-line").first().click();
        await wait(150);
      }
      await page.locator(".team-list:visible .member:not([data-who='lead']) .member-summary").first().click();
      await wait();
      const who = page.locator('dialog[open] [data-dialog="member"]');
      await seen('dialog[open] [data-dialog="member"]', "a member's window");
      await who.locator(".profile-setup-head").click();
      await wait(500);
      await who.locator(".profile-setup .select-trigger").first().click();
      await seen(".select-pop:popover-open", "a list in a member's window");
      await esc();
      await who.locator(".profile-dismiss").click();
      await seen(DIALOG, "the question before a member is dismissed");
      await esc();
      await esc();
      if (await who.count()) out.push({ check: "over a page", detail: "Esc did not close the member's window" });
      return out;
    },
  },
  {
    // a project with a thousand open tasks draws the first part of them, and every one can be reached
    name: "tasks: a thousand open",
    run: async ({ page, groupId }) => {
      const out = [];
      const fail = (detail) => out.push({ check: "many tasks", detail });
      const other = await page.context().newPage();
      other.setDefaultTimeout(10000);
      other.on("pageerror", (e) => fail(`script error: ${e.message.split("\n")[0]}`));
      // A refresh from Members or the map must see the same tasks as the conversation.
      const group = `/api/groups/${groupId}`;
      await other.route(
        (url) => (url.pathname === group && url.searchParams.has("conversation")) || url.pathname === `${group}/cards`,
        async (route) => {
          const res = await route.fetch();
          const body = await res.json();
          const cards = Array.isArray(body) ? body : body.cards;
          const made = Array.from({ length: 1000 }, (_, i) => ({
            ...cards[0],
            id: 5000 + i,
            title: `很多任务 ${i}`,
            body: "",
            // (the newest one is begun and has forty subtasks)
            status: i === 999 ? "doing" : "todo",
            flags: [],
            assignee: null,
            parent: null,
            children: i === 999 ? Array.from({ length: 40 }, (_, k) => 7000 + k) : [],
          }));
          const subs = made[999].children.map((id) => ({
            ...made[0],
            status: "todo",
            id,
            title: `子任务 ${id}`,
            parent: 5999,
            children: [],
          }));
          const allCards = [...cards, ...made, ...subs];
          await route.fulfill({ response: res, json: Array.isArray(body) ? allCards : { ...body, cards: allCards } });
        },
      );
      try {
        await other.goto(page.url());
        await other.locator(".stream:visible > .vrow").first().waitFor();
        await view(other, "members");
        await tab(other, "任务");
        const todo = other.locator('.task-section[data-section="todo"]:visible');
        const rows = todo.locator(".task-card");
        await rows.first().waitFor();
        if ((await rows.count()) !== 5) fail(`${await rows.count()} rows drawn at first, not 5`);
        if (+(await todo.locator(".board-count").textContent()) < 999) fail("the section does not count all of them");
        const parent = other.locator("#task-5999");
        const lines = parent.locator(".task-card.child");
        if ((await lines.count()) !== 20) fail(`${await lines.count()} of 40 subtasks drawn at first, not 20`);
        await parent.locator(".task-more").click();
        if ((await lines.count()) !== 40) fail(`${await lines.count()} of 40 subtasks after "show more"`);
        await todo.locator(".board-stage-list > .task-more").click();
        if ((await rows.count()) !== 55) fail(`${await rows.count()} rows after "show more", not 55`);

        const last = rows.last().locator(".task-body");
        // (a menu closes when what is under it scrolls)
        await last.scrollIntoViewIfNeeded();
        await other.waitForTimeout(300);
        await last.click({ button: "right" });
        if (!(await other.locator("[role=menu]:visible").count())) fail("no menu on the last row drawn");
        await other.keyboard.press("Escape");
        await last.focus();
        await other.keyboard.press("F2");
        if (!(await todo.locator(".rename input").count())) fail("F2 does not rename the last row drawn");
        await other.keyboard.press("Escape");

        // one far down the list, found by the search: it is unfolded there, in view, and Escape folds it
        await other.keyboard.press("Control+k");
        await other.keyboard.type("很多任务 500");
        await other.waitForTimeout(300);
        await other.keyboard.press("Enter");
        const unfolded = other.locator("#task-5500.is-open");
        await unfolded.waitFor();
        await other.waitForTimeout(1200);
        const seen = await other.evaluate(() => {
          const box = document.querySelector("#task-5500")?.getBoundingClientRect();
          return !!box && box.top >= 0 && box.bottom <= innerHeight ? null : JSON.stringify(box ?? "not drawn");
        });
        if (seen) fail(`a task far down the list is not in view once it is found: ${seen}`);
        await other.keyboard.press("Escape");
        await unfolded.waitFor({ state: "detached" });
        await other.waitForTimeout(400);
        // unfolded and folded again: the list is where it was, and nothing around it moved sideways
        const place = () =>
          other.evaluate(() => {
            const at = [];
            for (let el = document.querySelector("#task-5500"); el; el = el.parentElement)
              if (el.scrollTop || el.scrollLeft) at.push([el.classList[0], Math.round(el.scrollTop), el.scrollLeft]);
            return JSON.stringify(at);
          });
        // (one cut by the end of the list would move up as it unfolds)
        await other.evaluate(() => document.querySelector("#task-5500").scrollIntoView({ block: "center" }));
        const left = await place();
        if (JSON.parse(left).some(([, , x]) => x)) fail(`the panel is moved sideways after a task: ${left}`);
        // (a click by the mouse's way scrolls the row first)
        await other.evaluate(() => document.querySelector("#task-5500 .task-body").click());
        await unfolded.waitFor();
        await other.waitForTimeout(400);
        await other.keyboard.press("Escape");
        await other.waitForTimeout(1200);
        const found = await place();
        if (found !== left) fail(`the list lost its place under an unfolded task: ${left}, then ${found}`);
      } finally {
        await other.close();
      }
      return out;
    },
  },
  {
    name: "task detail",
    run: async ({ page, snap }) => {
      await tab(page, "任务");
      await page.locator('.task-section[data-section="doing"] .task-body:visible').first().click();
      await page.waitForTimeout(600);
      const out = await snap(await checks(page, [...all(".task-card.is-open"), ...all(".panel-col")]));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      return out;
    },
  },
  {
    name: "chat: notices, decision, attachment, markdown",
    run: async ({ page }) => {
      const groups = page.locator(".event-group:visible summary");
      for (const s of await groups.all()) await s.click();
      // a finished turn's run line, unfolded (overlay.mjs lays one under a member's message)
      for (const s of await page.locator(".message details.steps:not([open]) > summary:visible").all()) await s.click();
      await page.waitForTimeout(400);
      const [rRow, rButton] = await page.evaluate(() => {
        const s = getComputedStyle(document.documentElement);
        return [s.getPropertyValue("--r-row").trim(), s.getPropertyValue("--r-button").trim()];
      });
      return checks(page, [
        ...all(".conversation"),
        ["iconCentre", ".event-line, .event-group > summary"],
        [
          "edges",
          ".failure-report.failure-compact",
          "left",
          ["box:.failure-cause b", "box:.failure-owner > :first-child"],
          "failure notice",
        ],
        // the element that paints a row's hover fill has the row's radius (boss #6120, #6179: an
        // event line's looked square)
        ["corners", ".group-row", rRow],
        ["corners", ".event-text", rButton],
        ["centred", ".event-line, .event-group > summary", ".stream"],
        // every part of a message starts at its text edge, painted boxes included (boss #6169, #6191)
        [
          "blockEdges",
          ".message:not(.own) > .message-in",
          ["details.steps > summary", "details.steps > .steps-list", ".files > *"],
        ],
      ]);
    },
  },
  {
    // words said while working take one line a member under the last message, in the messages' columns;
    // a long message between members is folded, and opens (overlay.mjs lays both in)
    name: "chat: said while working",
    run: async ({ page, snap }) => {
      const out = [];
      const lines = page.locator(".asides:visible");
      if ((await lines.count()) !== 2)
        out.push({ check: "said while working", detail: `${await lines.count()} lines for two members` });
      const columns = () =>
        page.evaluate(() => {
          const L = window.__layout;
          const left = (sel) => {
            const el = [...document.querySelectorAll(sel)].filter(L.visible).at(-1);
            return el && Math.round(el.getBoundingClientRect().left * 10) / 10;
          };
          return [left(".message:not(.own) > .message-in"), left(".asides b"), left(".asides[open] li")];
        });
      const list = [...all(".conversation"), ["iconCentre", ".asides > summary"]];
      out.push(...(await snap(await checks(page, list))));
      await lines.first().locator("summary").click();
      await page.waitForTimeout(400);
      const [text, name, said] = await columns();
      if (Math.abs(text - name) > 1 || Math.abs(text - said) > 1)
        out.push({ check: "said while working", detail: `off the messages' text edge ${text}: ${name}, ${said}` });
      out.push(...(await snap(await checks(page, list))));
      await lines.first().locator("summary").click();
      const long = page.locator(".text.quiet.folded:visible");
      await openTalk(page, long);
      const folded = await long.count();
      if (!folded) out.push({ check: "said while working", detail: "a long message is not folded" });
      else {
        await page.locator(".quiet-more > button:visible").last().click();
        await page.waitForTimeout(200);
        if ((await long.count()) >= folded)
          out.push({ check: "said while working", detail: "a folded message did not open" });
        await page.locator(".quiet-more > button:visible").last().click();
      }
      await page.waitForTimeout(400);
      return out;
    },
  },
  {
    // what the boss sends is in the conversation before the daemon answers; one that fails is back in the box
    name: "chat: sending does not wait",
    run: async ({ page }) => {
      const out = [];
      const fail = (detail) => out.push({ check: "sending", detail });
      const box = page.locator(".composer textarea:visible");
      const words = "这句话马上就在";
      const shown = () => page.locator(".message.own:visible").filter({ hasText: words }).count();
      const history = page.locator(".history:visible").first();
      const gap = () => history.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
      let groupId;
      let answer;
      const asked = new Promise((r) => {
        answer = r;
      });
      const posts = (url) => /\/api\/groups\/\d+\/messages$/.test(url.pathname);
      await page.route(posts, async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        groupId = +/groups\/(\d+)/.exec(route.request().url())[1];
        await asked;
        await route.fulfill({ status: 500, json: { error: "no" } });
      });
      await history.evaluate((el) => (el.scrollTop -= 400));
      await page.waitForTimeout(200);
      await box.fill(words);
      await box.press("Enter");
      await page.waitForTimeout(250);
      if ((await shown()) !== 1) fail("the message is not in the conversation while it is on its way");
      if (await box.inputValue()) fail("the box still holds the message while it is on its way");
      await box.pressSequentially("后面的");
      // it was sent while scrolled up: the chat went to its end, and stays there when a member's message
      // comes in above the one on its way
      if ((await gap()) > 2) fail(`a message sent while scrolled up leaves the chat ${await gap()} px above its end`);
      await page.evaluate(
        (group_id) =>
          window.__layoutEvent({
            kind: "message",
            group_id,
            message: {
              id: 2 ** 40,
              group_id,
              sender: "kai",
              text: "这边也好了。",
              mentions: [],
              kind: "chat",
              reply_to: null,
              attachments: [],
              created_at: new Date().toISOString(),
            },
          }),
        groupId,
      );
      await page.waitForTimeout(300);
      if (!(await page.locator(".message:visible").filter({ hasText: "这边也好了。" }).count()))
        fail("the member's message is not shown");
      if ((await gap()) > 2) fail(`a member's message leaves the chat ${await gap()} px above its end`);
      answer();
      await page.waitForTimeout(400);
      if (await shown()) fail("a message that was not delivered stays in the conversation");
      if ((await box.inputValue()) !== `${words}\n后面的`)
        fail("a message that was not delivered is not back in the box");
      await box.fill("");
      await page.unroute(posts);
      return out;
    },
  },
  {
    // a chat that holds hundreds of rows works with its newest part: opened, read back and left
    name: "chat: opens with hundreds of rows",
    run: async ({ page }) => {
      const out = [];
      const fail = (detail) => out.push({ check: "long chat", detail });
      const other = await page.context().newPage();
      other.on("pageerror", (e) => fail(`script error: ${e.message.split("\n")[0]}`));
      await other.route(
        (url) => /\/api\/groups\/\d+$/.test(url.pathname) && url.searchParams.has("conversation"),
        async (route) => {
          const res = await route.fetch();
          const body = await res.json();
          const last = body.messages.at(-1);
          const made = Array.from({ length: 900 }, (_, i) => ({
            ...last,
            id: last.id + 1 + i,
            sender: body.members[i % body.members.length].name,
            kind: i % 5 ? "aside" : "chat",
            text: `第 ${i} 句`,
            mentions: [],
            attachments: [],
            reply_to: null,
            run_id: null,
            meta: null,
          }));
          await route.fulfill({ response: res, json: { ...body, messages: [...body.messages, ...made] } });
        },
      );
      const history = other.locator(".history:visible").first();
      const gap = () => history.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
      for (const visit of ["opened", "loaded again"]) {
        if (visit === "opened") await other.goto(page.url());
        else await other.reload();
        const shown = await other
          .locator(".stream:visible > .vrow")
          .first()
          .waitFor({ timeout: 10000 })
          .then(() => true)
          .catch(() => false);
        if (!shown) {
          fail(`${visit}: the chat is not shown`);
          break;
        }
        await other.waitForTimeout(600);
        if ((await gap()) > 2) fail(`${visit}: ${await gap()} px above the newest message`);
      }
      if (!out.length) {
        // back to the first of them, past where the part began
        const found = other.locator(".vrow:visible").filter({ hasText: /第 0 句/ });
        for (let i = 0; i < 120 && !(await found.count()); i++) {
          await history.evaluate((el) => (el.scrollTop -= 700));
          await other.waitForTimeout(60);
        }
        if (!(await found.count())) fail("reading back does not reach the older messages");
        await other.locator(".jump-latest:visible").click();
        await other.waitForTimeout(400);
        if ((await gap()) > 2) fail(`back at the end: ${await gap()} px above the newest message`);
      }
      await other.close();
      return out;
    },
  },
  {
    // the conversation is one Tab stop, the newest message in view; the arrows go through the messages
    name: "chat: one tab stop",
    run: async ({ page }) => {
      const out = [];
      const at = () =>
        page.evaluate(() => {
          const a = document.activeElement;
          const id = a.closest("[id*='-m']")?.id.split("-m")[1];
          return a.matches(".composer textarea") ? "box" : id ? `message ${id}` : "outside";
        });
      const press = async (key, want) => {
        await page.keyboard.press(key);
        const got = await at();
        if (!want(got)) out.push({ check: "tab stops", detail: `${key} goes to: ${got}` });
        return got;
      };
      const message = (x) => x.startsWith("message");
      await page.locator(".composer textarea:visible").click();
      const newest = await press("Shift+Tab", message);
      const other = await press("ArrowUp", (x) => message(x) && x !== newest);
      await press("ArrowDown", (x) => x === newest);
      await press("ArrowUp", (x) => x === other);
      await press("Shift+Tab", (x) => x === "outside");
      await press("Tab", message);
      let last = "";
      for (let i = 0; i < 12 && last !== "box"; i++) {
        await page.keyboard.press("Tab");
        last = await at();
        if (message(last) && last !== newest) break;
      }
      if (last !== "box") out.push({ check: "tab stops", detail: `Tab goes from ${newest} to: ${last}` });
      return out;
    },
  },
  {
    // #374: each wheel step moves the messages on screen by the step, also while a page of older
    // messages comes in above them. (Headless wheel input does not animate; the jump the boss saw came
    // from Chromium's compositor-run smooth scroll in a reverse scroller.) The rows are a virtual list in
    // the page's flow: the scroller runs from the top with scroll anchoring on while the reader is in
    // the history, which holds the rows.
    name: "chat: scrolling up",
    run: async ({ page }) => {
      const out = [];
      const history = page.locator(".history:visible").first();
      const box = await history.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      // the rows drawn: older ones are drawn as they come into view
      const drawn = () =>
        history.evaluate((el) => [...el.querySelectorAll(":scope > .stream > .vrow")].map((r) => r.dataset.key));
      const seen = new Set(await drawn());
      const first = seen.size;
      let step = 0;
      for (; step < 60; step++) {
        const at = await history.evaluate((el) => {
          // the first row reaching past the view's upper third
          const line = el.getBoundingClientRect().top + el.clientHeight / 3;
          const row = [...el.querySelectorAll(":scope > .stream > .vrow")].find(
            (r) => r.getBoundingClientRect().bottom > line,
          );
          return row && { key: row.dataset.key, top: row.getBoundingClientRect().top, room: el.scrollTop };
        });
        if (!at || at.room < 1) break;
        await page.mouse.wheel(0, -100);
        await page.waitForTimeout(250);
        const top = await history.evaluate(
          (el, key) => el.querySelector(`:scope > .stream > .vrow[data-key="${key}"]`)?.getBoundingClientRect().top,
          at.key,
        );
        for (const key of await drawn()) seen.add(key);
        const want = Math.min(100, at.room);
        if (top === undefined || Math.abs(top - at.top - want) > 2) {
          out.push({
            check: "scroll step",
            detail: `wheel 100 px moved the reading line ${Math.round(top - at.top)} px (step ${step + 1})`,
            box,
          });
          break;
        }
      }
      // (read while reading history: at the newest message the list keeps the end itself)
      const flow = await history.evaluate((el) => {
        const s = getComputedStyle(el);
        return { anchoring: CSS.supports("overflow-anchor", "auto"), dir: s.flexDirection, anchor: s.overflowAnchor };
      });
      if (flow.dir !== "column" || (flow.anchoring && flow.anchor === "none"))
        out.push({ check: "scroll direction", detail: `${flow.dir}, overflow-anchor ${flow.anchor}`, box });
      if (seen.size === first)
        out.push({ check: "scroll step", detail: `no older row was drawn (${step} steps)`, box });
      // back to the newest message for the next scenarios
      await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(300);
      return out;
    },
  },
  {
    // #837: header folder actions menu + Ctrl/⌘F in-chat search bar, stepping, and Escape restore.
    name: "chat: header folder actions & in-chat search",
    run: async ({ page, snap }) => {
      const out = [];
      const history = page.locator(".history:visible").first();
      await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(250);

      out.push(...(await snap(await checks(page, all(".chat-pane > .group-head")))));

      // the header's right-end control: direct search button when search is the only item, else a menu with search first
      const headBtn = page.locator(".head-more button:visible").first();
      const isMenu = (await headBtn.getAttribute("aria-haspopup")) === "menu";
      await headBtn.click();
      if (isMenu) {
        await page.locator(".action-pop:popover-open").waitFor();
        await page.waitForTimeout(200);
        if (!(await page.locator('.action-pop:popover-open [data-action-id="find"]').count()))
          out.push({ check: "header menu", detail: "the search is not in it" });
        out.push(...(await snap(await checks(page, all(".action-pop:popover-open")))));
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      } else {
        await page.locator(".chat-find input[type='search']:visible").waitFor();
        await page.waitForTimeout(200);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      // open in-chat search with Ctrl+F, search across history, step older, then Esc restores bottom
      await page.keyboard.press("Control+f");
      const input = page.locator(".chat-find input[type='search']:visible");
      await input.waitFor();
      await input.fill("进度记录");
      await page
        .locator(".chat-find .find-count")
        .filter({ hasText: /^1 \/ / })
        .waitFor({ timeout: 5000 });
      await page.waitForTimeout(350);
      out.push(...(await snap(await checks(page, all(".chat-pane > .group-head")))));
      const activeCount = await page.locator(".message.find-current:visible").count();
      if (activeCount !== 1)
        out.push({ check: "in-chat search", detail: `expected 1 .find-current row, got ${activeCount}` });

      await input.press("Enter");
      await page
        .locator(".chat-find .find-count")
        .filter({ hasText: /^2 \/ / })
        .waitFor({ timeout: 5000 });
      await page.waitForTimeout(200);

      // the pointer rests on the close button and its tip is up: one Esc in the field still closes
      await page.locator(".chat-find .find-close").hover();
      await page.waitForTimeout(600);
      await input.press("Escape");
      await page.waitForTimeout(400);
      if (await page.locator(".chat-find").count())
        out.push({ check: "in-chat search", detail: "Escape did not close .chat-find" });
      const gap = await history.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
      if (gap > 4) out.push({ check: "in-chat search", detail: `Escape left chat ${gap} px above newest end` });
      return out;
    },
  },
  {
    // #837: jump-to-latest pill appears when scrolled away from the newest end and returns on click.
    name: "chat: jump to latest",
    run: async ({ page, snap }) => {
      const out = [];
      const history = page.locator(".history:visible").first();
      const latest = page.locator(".conversation:visible .jump-latest").first();
      await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(250);
      if (!(await latest.isHidden()))
        out.push({ check: "jump to latest", detail: ".jump-latest should be hidden at the newest end" });

      // (by the wheel, as a reader does: a list moved by a script may still go back to its end)
      await history.hover();
      await page.mouse.wheel(0, -500);
      await page.waitForTimeout(300);
      if (await latest.isHidden())
        out.push({ check: "jump to latest", detail: ".jump-latest did not appear after scrolling up" });
      out.push(...(await snap(await checks(page, all(".dock")))));
      const geom = await page.evaluate(() => {
        const convEl = [...document.querySelectorAll(".conversation")].find(window.__layout.visible);
        const pill = convEl?.querySelector(".jump-latest")?.getBoundingClientRect();
        const dock = convEl?.querySelector(".dock")?.getBoundingClientRect();
        const conv = convEl?.getBoundingClientRect();
        return pill && dock && conv ? { pill, dock, conv } : null;
      });
      if (geom) {
        if (geom.pill.bottom > geom.dock.top + 1)
          out.push({
            check: "jump to latest",
            detail: `.jump-latest overlaps .dock (${Math.round(geom.pill.bottom)} > ${Math.round(geom.dock.top)})`,
            box: geom.pill,
          });
        if (geom.pill.right > geom.conv.right + 1 || geom.pill.left < geom.conv.left - 1)
          out.push({ check: "jump to latest", detail: ".jump-latest overflows .conversation", box: geom.pill });
        const pillMid = (geom.pill.left + geom.pill.right) / 2;
        const dockMid = (geom.dock.left + geom.dock.right) / 2;
        if (Math.abs(pillMid - dockMid) > 1.5)
          out.push({
            check: "jump to latest",
            detail: `.jump-latest is not centred over .dock (pill centre ${pillMid.toFixed(1)} vs dock centre ${dockMid.toFixed(1)})`,
            box: geom.pill,
          });
      }

      await latest.click();
      await page.waitForTimeout(350);
      const gap = await history.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
      if (gap > 4) out.push({ check: "jump to latest", detail: `click left chat ${gap} px above newest end` });
      if (!(await latest.isHidden()))
        out.push({ check: "jump to latest", detail: ".jump-latest stayed visible at the newest end" });
      return out;
    },
  },
  {
    // #560: narrowing or widening the chat column (opening a wide detail or resizing the window)
    // must keep the newest end pinned when the reader was already there.
    name: "chat: keeps the newest end on width change",
    run: async ({ page }) => {
      const out = [];
      const history = page.locator(".history:visible").first();
      const box = await history.boundingBox();
      const gap = () => history.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
      await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(350);

      // a document's page opens over the panel and closes with Esc: the chat keeps its end
      await tab(page, "知识");
      const doc = page.locator(".panel-tab:visible .document").first();
      const dialog = page.locator('.detail-page[data-page="wide"]');
      if (await doc.count()) {
        await doc.click();
        await dialog.waitFor();
        await page.waitForTimeout(350);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(450);
        const g1 = await gap();
        if (g1 > 2) out.push({ check: "chat end after a detail closes", detail: `${g1} px above newest end`, box });
      }

      // window resize narrower and back
      const vp = page.viewportSize();
      if (vp) {
        await page.setViewportSize({ width: Math.max(760, vp.width - 180), height: vp.height });
        await page.waitForTimeout(450);
        const g2 = await gap();
        if (g2 > 2) out.push({ check: "chat end on window narrow", detail: `${g2} px above newest end`, box });
        await page.setViewportSize(vp);
        await page.waitForTimeout(450);
        const g3 = await gap();
        if (g3 > 2) out.push({ check: "chat end on window restore", detail: `${g3} px above newest end`, box });
      }
      await tab(page, "任务");
      return out;
    },
  },
  {
    // #603: at the maximum chat font size (20px), live resize + width changes still keep the newest end pinned.
    name: "chat: keeps the newest end at max chat size",
    run: async ({ page }) => {
      const out = [];
      const history = page.locator(".history:visible").first();
      const box = await history.boundingBox();
      const gap = () => history.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
      await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(350);

      // bump chat font size to max (20px) through Settings → Appearance
      await page.keyboard.press("Control+Comma");
      const chatInput = page.locator(".sheet-dialog input.px-value").nth(1);
      await chatInput.waitFor();
      await chatInput.fill("20");
      await chatInput.press("Enter");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(450);

      const gLive = await gap();
      if (gLive > 2)
        out.push({ check: "chat end after chat size -> 20px", detail: `${gLive} px above newest end`, box });

      const vp = page.viewportSize();
      if (vp) {
        await page.setViewportSize({ width: Math.max(760, vp.width - 180), height: vp.height });
        await page.waitForTimeout(450);
        const gNarrow = await gap();
        if (gNarrow > 2)
          out.push({ check: "chat end on narrow at 20px", detail: `${gNarrow} px above newest end`, box });
        await page.setViewportSize(vp);
        await page.waitForTimeout(450);
        const gRestore = await gap();
        if (gRestore > 2)
          out.push({ check: "chat end on restore at 20px", detail: `${gRestore} px above newest end`, box });
      }

      // reset chat size back to default so later scenarios run at default
      await page.keyboard.press("Control+Comma");
      await page.locator(".sheet-dialog .px-reset").last().click();
      await page.keyboard.press("Escape");
      await page.waitForTimeout(350);
      return out;
    },
  },
  {
    name: "rail",
    run: async ({ page }) =>
      checks(page, [
        ...all(".rail"),
        ["rowHeights", ".rail .group-row", ROW_SCALE],
        ["iconCentre", ".rail .group-row"],
      ]),
  },
  {
    name: "settings",
    run: async ({ page, snap }) => {
      await page.keyboard.press("Control+Comma");
      await page.waitForTimeout(600);
      const out = await snap(await checks(page, all(".sheet-dialog")));
      // the section names fit in every language, not only the one the run uses
      const pick = async (nth) => {
        await page.locator(".settings-body [role=combobox]").first().click();
        await page.locator("[role=listbox] [role=option]").nth(nth).click();
        await page.waitForTimeout(300);
      };
      // the language list: follow the system, then LOCALES (zh-CN, en)
      await pick(2);
      const cut = await page.$$eval(".settings-nav button", (bs) =>
        bs.filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent.trim()),
      );
      for (const name of cut) out.push({ check: "settings", detail: `in English the section "${name}" is cut` });
      // the hints of the remote join fields fit, in English, at the default and the largest UI font
      const hints = async (size) => {
        await page.locator('.settings-nav [role=tab][data-section="remote"]').click();
        await page.locator(".remote-join-fields input").first().waitFor();
        await page.waitForTimeout(300);
        const cutHints = await page.$$eval(".remote-join-fields input", (fields) => {
          const ctx = document.createElement("canvas").getContext("2d");
          return fields
            .filter((f) => {
              const cs = getComputedStyle(f);
              ctx.font = cs.font;
              // the drawn width: an input's clientWidth already leaves its padding out
              const room = f.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
              f.dataset.need = `${Math.ceil(ctx.measureText(f.placeholder).width)} px in ${Math.floor(room)}`;
              return ctx.measureText(f.placeholder).width > room + 0.5;
            })
            .map((f) => `${f.placeholder}" (${f.dataset.need})`);
        });
        for (const hint of cutHints) out.push({ check: "settings", detail: `at UI ${size} the hint "${hint} is cut` });
        const lines = await page.$$eval(".remote-join-fields > *", (es) => new Set(es.map((e) => e.offsetTop)).size);
        if (size === "13 px" && lines > 1)
          out.push({ check: "settings", detail: "at UI 13 px the join fields take two lines" });
        await page.locator('.settings-nav [role=tab][data-section="appearance"]').click();
        await page.waitForTimeout(200);
      };
      await hints("13 px");
      const step = page.locator(".settings-body .px-step");
      for (let i = 0; i < 3; i++) await step.nth(1).click();
      await hints("16 px");
      for (let i = 0; i < 3; i++) await step.nth(0).click();
      await pick(0);
      // ui/Dialog keeps the focus inside the dialog by itself (it is not modal): Tab goes round it
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press(i % 3 ? "Tab" : "Shift+Tab");
        if (!(await page.evaluate(() => !!document.activeElement?.closest("dialog[open]")))) {
          out.push({ check: "settings", detail: "Tab left the open dialog" });
          break;
        }
      }
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      return out;
    },
  },
  {
    name: "new group",
    run: async ({ page, snap }) => {
      await page.keyboard.press("Control+n");
      await page.waitForTimeout(600);
      const out = await snap(await checks(page, all(".sheet-dialog")));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      return out;
    },
  },
  {
    name: "search",
    run: async ({ page, snap }) => {
      await page.keyboard.press("Control+k");
      await page.waitForTimeout(600);
      const out = await snap(
        await checks(page, [
          ...all(".sheet-dialog"),
          ["rowHeights", ".palette-entry", ROW_SCALE],
          ["iconCentre", ".palette-entry"],
        ]),
      );
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      return out;
    },
  },
  {
    name: "inbox",
    run: async ({ page, snap }) => {
      await page.locator(".rail .inbox:visible").click();
      await page.locator(".sheet-dialog[data-dialog='inbox']").waitFor();
      await page.waitForTimeout(400);
      const out = await snap(await checks(page, all(".sheet-dialog[data-dialog='inbox']")));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      return out;
    },
  },
  {
    name: "schedules",
    run: async ({ page, snap }) => {
      const out = [];
      await page.locator(".rail .rail-schedules:visible").click();
      await page.locator(".schedules-pane:visible").waitFor();
      await page.waitForTimeout(300);
      out.push(...(await snap(await checks(page, all(".schedules-pane")))));

      const checksToggle = page.locator(".schedules-pane .sched-checks .quiet-line");
      if (await checksToggle.count()) {
        await checksToggle.click();
        await page.waitForTimeout(300);
        const text = await page.locator(".schedules-pane").innerText();
        if (text.includes("RAW_LAYOUT_CHECK_OUT") || text.includes("/tmp/nightly.done"))
          out.push({ check: "schedules", detail: "raw --when command or output leaked into UI" });
        out.push(...(await snap(await checks(page, all(".schedules-pane")))));
      }

      await page.locator(".schedules-pane .sched-open").first().click();
      await page.waitForTimeout(300);
      if (await page.locator(".schedules-pane:visible").count())
        out.push({ check: "schedules", detail: "clicking a schedule row did not return to the project thread" });
      return out;
    },
  },
  {
    // #856: zooming and panning inside the image viewer must keep the header and floating toolbar
    // inside the viewport, above the clipped stage, and clickable.
    name: "image viewer, zoomed",
    run: async ({ page, snap }) => {
      const out = [];
      const history = page.locator(".history:visible").first();
      await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(250);

      await page.locator(".attachment .sheet:not(.is-video):visible").first().click();
      await page.locator(".viewer-stage img.ready").waitFor();
      await page.waitForTimeout(200);
      const imageFocusOnButton = await page.evaluate(() => !!document.activeElement?.closest("button"));
      if (imageFocusOnButton)
        out.push({ check: "image viewer focus", detail: "initial focus landed on a button instead of the stage" });

      const zoomIn = page.locator(".viewer-tools button").nth(2);
      for (let i = 0; i < 6; i++) await zoomIn.click();
      await page.waitForTimeout(200);

      out.push(...(await snap(await checks(page, all(".viewer")))));

      const verifyControls = async (phase) => {
        const problems = await page.evaluate((phase) => {
          const errs = [];
          const vp = { x: 0, y: 0, width: innerWidth, height: innerHeight };
          const viewer = document.querySelector(".viewer")?.getBoundingClientRect();
          const bar = document.querySelector(".viewer-bar")?.getBoundingClientRect();
          const stage = document.querySelector(".viewer-stage")?.getBoundingClientRect();
          const tools = document.querySelector(".viewer-tools")?.getBoundingClientRect();
          const img = document.querySelector(".viewer-stage img")?.getBoundingClientRect();
          if (!viewer || !bar || !stage || !tools || !img) {
            errs.push({ check: "image viewer", detail: `${phase}: missing viewer elements`, box: vp });
            return errs;
          }
          if (viewer.top < -1 || viewer.left < -1 || viewer.bottom > innerHeight + 1 || viewer.right > innerWidth + 1)
            errs.push({
              check: "image viewer bounds",
              detail: `${phase}: .viewer overflows viewport (${Math.round(viewer.left)},${Math.round(viewer.top)} ${Math.round(viewer.width)}×${Math.round(viewer.height)} in ${innerWidth}×${innerHeight})`,
              box: vp,
            });
          if (stage.top < bar.bottom - 1 || stage.bottom > tools.top + 1)
            errs.push({
              check: "image viewer stage",
              detail: `${phase}: stage [${Math.round(stage.top)}, ${Math.round(stage.bottom)}] invades bar/tools [${Math.round(bar.bottom)}, ${Math.round(tools.top)}]`,
              box: vp,
            });
          if (phase === "zoomed") {
            const dx = Math.abs(img.left + img.width / 2 - (stage.left + stage.width / 2));
            const dy = Math.abs(img.top + img.height / 2 - (stage.top + stage.height / 2));
            if (dx > 2 || dy > 2)
              errs.push({
                check: "image viewer centre",
                detail: `zoomed image off stage centre by (${dx.toFixed(1)}, ${dy.toFixed(1)}) px`,
                box: vp,
              });
          }
          for (const btn of document.querySelectorAll(".viewer-bar button, .viewer-tools button, .viewer-edge")) {
            const r = btn.getBoundingClientRect();
            const label = btn.getAttribute("aria-label") || btn.textContent?.trim() || "button";
            if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) {
              errs.push({
                check: "image viewer control",
                detail: `${phase}: "${label}" outside viewport (${Math.round(r.left)},${Math.round(r.top)}–${Math.round(r.right)},${Math.round(r.bottom)})`,
                box: vp,
              });
              continue;
            }
            if (btn.disabled) continue;
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            if (!hit || !btn.contains(hit))
              errs.push({
                check: "image viewer control",
                detail: `${phase}: "${label}" covered by ${hit ? hit.tagName.toLowerCase() : "nothing"}`,
                box: { x: r.left - 8, y: r.top - 8, width: r.width + 16, height: r.height + 16 },
              });
          }
          return errs;
        }, phase);
        out.push(...(await snap(problems)));
      };

      await verifyControls("zoomed");

      // pan up toward the header bar and down toward the toolbar
      const stageBox = await page.locator(".viewer-stage").boundingBox();
      if (stageBox) {
        const cx = stageBox.x + stageBox.width / 2;
        const cy = stageBox.y + stageBox.height / 2;
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx + 120, cy - 180, { steps: 4 });
        await page.mouse.up();
        await page.waitForTimeout(100);
        await verifyControls("panned up");

        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx - 120, cy + 220, { steps: 4 });
        await page.mouse.up();
        await page.waitForTimeout(100);
        await verifyControls("panned down");
      }

      // close via the header button to confirm it receives real clicks
      await page.locator(".viewer-bar .tool").last().click();
      await page.waitForTimeout(300);
      return out;
    },
  },
  {
    // #872: chat video opens muted in the built-in viewer, steps across group media chronologically
    // without scrolling chat behind it, and shows sender/time + controls cleanly.
    name: "media viewer, video",
    run: async ({ page, snap }) => {
      const out = [];
      const history = page.locator(".history:visible").first();
      await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(250);

      await page.locator(".attachment .sheet.is-video:visible").first().click();
      await page.locator(".viewer--video .media-controls").waitFor({ timeout: 5000 });
      await page.waitForTimeout(250);
      const beforeTop = await history.evaluate((el) => Math.round(el.scrollTop));

      const state = await page.evaluate(() => {
        const v = document.querySelector(".viewer--video video");
        const origin = document.querySelector(".viewer-origin")?.textContent?.trim() ?? "";
        const count = document.querySelector(".viewer-count")?.textContent?.trim() ?? "";
        const nextBtn = document.querySelector(".viewer-edge--next");
        const active = document.activeElement;
        return {
          muted: v?.muted ?? false,
          hasFrame: (v?.videoWidth ?? 0) > 0 && (v?.videoHeight ?? 0) > 0,
          origin,
          count,
          nextDisabled: !!nextBtn?.hasAttribute("disabled"),
          focusOnButton: !!active?.closest("button"),
          focusOnStage: !!active?.classList.contains("viewer-stage"),
        };
      });
      if (!state.hasFrame) out.push({ check: "video viewer", detail: "video frame did not decode" });
      if (!state.muted) out.push({ check: "video viewer", detail: "chat video should open muted" });
      if (state.focusOnButton || !state.focusOnStage)
        out.push({ check: "video viewer focus", detail: "initial focus should be on .viewer-stage, not a button" });
      if (!state.origin.includes("mira"))
        out.push({ check: "video viewer", detail: `expected sender mira in .viewer-origin, got "${state.origin}"` });
      if (state.count !== "2 / 2")
        out.push({ check: "video viewer", detail: `expected counter "2 / 2", got "${state.count}"` });
      if (!state.nextDisabled)
        out.push({ check: "video viewer", detail: "next button should be disabled on the newest item" });

      // Space right after opening toggles playback rather than activating an action button (#890)
      const beforeSpace = await page.evaluate(() => document.querySelector(".viewer--video video")?.paused ?? null);
      await page.keyboard.press("Space");
      await page.waitForTimeout(150);
      const afterSpace = await page.evaluate(() => ({
        open: !!document.querySelector(".viewer--video"),
        paused: document.querySelector(".viewer--video video")?.paused ?? null,
      }));
      if (!afterSpace.open)
        out.push({ check: "video viewer focus", detail: "Space closed the viewer instead of toggling playback" });
      else if (beforeSpace !== null && afterSpace.paused === beforeSpace)
        out.push({ check: "video viewer focus", detail: "Space did not toggle playback right after opening" });

      out.push(...(await snap(await checks(page, all(".viewer")))));

      // step back to the older image in the group's chat without moving the chat scroller
      await page.keyboard.press("ArrowLeft");
      await page.locator(".viewer-stage img.ready").waitFor({ timeout: 5000 });
      await page.waitForTimeout(200);
      const stepped = await page.evaluate(() => ({
        origin: document.querySelector(".viewer-origin")?.textContent?.trim() ?? "",
        count: document.querySelector(".viewer-count")?.textContent?.trim() ?? "",
        prevDisabled: !!document.querySelector(".viewer-edge--prev")?.hasAttribute("disabled"),
        focusOnButton: !!document.activeElement?.closest("button"),
      }));
      if (!stepped.origin.includes("iris"))
        out.push({ check: "video viewer", detail: `expected sender iris after ArrowLeft, got "${stepped.origin}"` });
      if (stepped.count !== "1 / 2")
        out.push({ check: "video viewer", detail: `expected counter "1 / 2", got "${stepped.count}"` });
      if (!stepped.prevDisabled)
        out.push({ check: "video viewer", detail: "prev button should be disabled on the oldest item" });
      if (stepped.focusOnButton)
        out.push({ check: "video viewer focus", detail: "focus landed on a button after stepping" });

      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      const afterTop = await history.evaluate((el) => Math.round(el.scrollTop));
      if (Math.abs(afterTop - beforeTop) > 2)
        out.push({
          check: "video viewer",
          detail: `stepping scrolled chat by ${afterTop - beforeTop} px (${beforeTop} -> ${afterTop})`,
        });
      await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(200);
      return out;
    },
  },
  {
    // #872: selecting a video in the 文件 tab plays it inline inside the file's page.
    name: "files, video preview",
    run: async ({ page, snap }) => {
      const out = [];
      await tab(page, "文件");
      const docs = page.locator('.file-tree:visible [data-path="docs"]').first();
      const expanded = await docs.getAttribute("aria-expanded");
      if (expanded !== "true") {
        await docs.click();
        await page.locator('.file-tree:visible [data-path="docs/demo.webm"]').waitFor();
      }
      await page.locator('.file-tree:visible [data-path="docs/demo.webm"]').first().click();
      await page.locator('.detail-page[data-page="wide"] .viewer--inline .media-controls').waitFor({
        timeout: 5000,
      });
      await page.waitForTimeout(250);

      out.push(...(await snap(await checks(page, all('.detail-page[data-page="wide"]')))));

      const state = await page.evaluate(() => {
        const v = document.querySelector('.detail-page[data-page="wide"] .viewer--inline video');
        const active = document.activeElement;
        return {
          paused: v?.paused ?? false,
          hasFrame: (v?.videoWidth ?? 0) > 0 && (v?.videoHeight ?? 0) > 0,
          focusOnButton: !!active?.closest("button"),
          focusOnStage: !!active?.classList.contains("viewer-stage"),
        };
      });
      if (!state.hasFrame) out.push({ check: "files video preview", detail: "inline video frame did not decode" });
      if (!state.paused) out.push({ check: "files video preview", detail: "文件 video preview should start paused" });
      if (state.focusOnButton || !state.focusOnStage)
        out.push({
          check: "files video preview focus",
          detail: "initial focus should be on .viewer-stage, not a button",
        });

      await page.keyboard.press("Space");
      await page.waitForTimeout(150);
      const playingAfterSpace = await page.evaluate(
        () => !(document.querySelector('.detail-page[data-page="wide"] .viewer--inline video')?.paused ?? true),
      );
      if (!playingAfterSpace)
        out.push({ check: "files video preview focus", detail: "Space did not start playback right after opening" });

      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      await tab(page, "任务");
      return out;
    },
  },
  {
    // #923: complex Markdown tables (many columns, inline code, #card chips, links, long URLs,
    // CJK+English) in both member messages, boss own bubbles, and 知识 documents never overlap cells
    // or overflow their containers, including at larger chat font sizes.
    name: "chat & library: complex markdown tables",
    run: async ({ page, snap }) => {
      const out = [];
      const history = page.locator(".history:visible").first();
      const complex = page.locator(".md-table").filter({ hasText: "Chat Markdown" }).first();
      await openTalk(page, complex);
      await complex.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
      out.push(...(await snap(await checks(page, [...all(".conversation"), ["tables", ".conversation"]]))));

      // scroll the wide table horizontally to its right edge and re-check cell containment
      await complex.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
      });
      await page.waitForTimeout(150);
      out.push(...(await snap(await checks(page, [...all(".conversation"), ["tables", ".conversation"]]))));
      await complex.evaluate((el) => {
        el.scrollLeft = 0;
      });

      // boss own message bubble containing a multi-column table must stay inside .stream
      const bossTable = page.locator(".message.own .md-table").first();
      await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(250);
      await bossTable.scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      out.push(...(await snap(await checks(page, [...all(".conversation"), ["tables", ".conversation"]]))));

      // verify larger chat font (20px) re-measures virtual rows cleanly with no row overlap
      await page.evaluate(() => document.documentElement.style.setProperty("--text-chat", "20px"));
      await page.waitForTimeout(250);
      const rowOverlap = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".stream > .vrow")];
        for (let i = 0; i + 1 < rows.length; i++) {
          const a = rows[i].getBoundingClientRect();
          const b = rows[i + 1].getBoundingClientRect();
          if (a.bottom > b.top + 1) return { i, px: Math.round(a.bottom - b.top) };
        }
        return null;
      });
      if (rowOverlap)
        out.push({
          check: "table row measure",
          detail: `at 20px chat font, .vrow ${rowOverlap.i} overlaps next row by ${rowOverlap.px} px`,
        });
      out.push(...(await snap(await checks(page, [["tables", ".conversation"]]))));
      await page.evaluate(() => document.documentElement.style.removeProperty("--text-chat"));
      await page.waitForTimeout(150);

      // library document (.doc-text) with complex 6-col and 8-col tables
      await tab(page, "知识");
      const folder = page.locator(".library-folder:visible > summary").filter({ hasText: "规范" }).first();
      const open = await folder.evaluate((s) => s.parentElement?.hasAttribute("open"));
      if (!open) {
        await folder.click();
        await page.waitForTimeout(200);
      }
      await page.locator(".document:visible").filter({ hasText: "表格样本" }).first().click();
      await page.locator(".doc-reader .md-table").first().waitFor({ timeout: 5000 });
      await page.waitForTimeout(250);
      out.push(...(await snap(await checks(page, [...all(".sheet-dialog"), ["tables", ".sheet-dialog"]]))));

      await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
      await tab(page, "任务");
      await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.waitForTimeout(200);
      return out;
    },
  },
  {
    // the button is for a reader who is away from the newest message, not for one it just came in for
    // (last: its messages stay in the conversation)
    name: "chat: no jump button at the newest message",
    run: async ({ page, groupId }) => {
      const out = [];
      const fail = (detail) => out.push({ check: "jump button", detail });
      const history = page.locator(".history:visible").first();
      const latest = page.locator(".conversation:visible .jump-latest").first();
      let id = 2 ** 41;
      const say = (kind = "chat") =>
        page.evaluate(
          ([group_id, id, kind]) =>
            window.__layoutEvent({
              kind: kind === "aside" ? "aside" : "message",
              group_id,
              message: {
                id,
                group_id,
                sender: "kai",
                text: "又一句。",
                mentions: [],
                kind,
                reply_to: null,
                attachments: [],
                meta: null,
                created_at: new Date().toISOString(),
              },
            }),
          [groupId, id++, kind],
        );
      const gap = () => history.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
      const up = async (px) => {
        await history.evaluate((el) => (el.scrollTop = el.scrollHeight));
        await page.waitForTimeout(300);
        await history.evaluate((el, px) => (el.scrollTop -= px), px);
        await page.waitForTimeout(400);
      };
      for (const px of [0, 3, 30, 45]) {
        await up(px);
        await say();
        await page.waitForTimeout(400);
        if ((await gap()) > 2 || !(await latest.isHidden()))
          fail(
            `a message that comes in ${px} px above the end: ${await gap()} px away, button ${await latest.isVisible()}`,
          );
      }
      // further up the chat stays, and the button tells how many came
      await up(200);
      await say();
      await say();
      await page.waitForTimeout(400);
      if ((await gap()) < 250) fail(`a message moved a reader 200 px above the end to ${await gap()} px`);
      if (!/2/.test(await latest.innerText())) fail(`two new messages read "${await latest.innerText()}"`);
      // the end comes to the reader: what is below them folds
      for (let i = 0; i < 4; i++) await say("aside");
      await up(0);
      const run = page.locator(".history:visible .asides summary").last();
      await run.click();
      await up(80);
      if (await latest.isHidden()) fail("no button 80 px above the end");
      await run.click();
      await page.waitForTimeout(500);
      if ((await gap()) <= 2 && !(await latest.isHidden())) fail("the button stays after the end came to the reader");
      return out;
    },
  },
  {
    // a chat at its end lets go of its older rows, and a notice comes in above the last row before the browser
    // has told where that left the view
    name: "chat: stays at its end while older rows are let go",
    run: async ({ page, groupId }) => {
      const got = await page.evaluate(async (group_id) => {
        const el = [...document.querySelectorAll(".history")].find((x) => x.offsetParent);
        el.scrollTop = el.scrollHeight;
        await new Promise((r) => {
          setTimeout(r, 400);
        });
        let id = 2 ** 42;
        const say = (kind, text) =>
          window.__layoutEvent({
            kind: "message",
            group_id,
            message: {
              id: ++id,
              group_id,
              sender: kind === "system" ? "system" : "kai",
              text,
              kind,
              mentions: [],
              reply_to: null,
              attachments: [],
              meta: null,
              created_at: new Date().toISOString(),
            },
          });
        let [cuts, left, high] = [0, 0, 0];
        const rows = new MutationObserver(() => {
          const height = el.scrollHeight;
          const last = [...el.querySelectorAll(".vrow")].at(-1);
          const cut = height < high - 3000 && last.dataset.key.startsWith("s");
          high = cut ? 0 : Math.max(high, height);
          if (!cut) return;
          cuts++;
          say("system", "一条动态");
        });
        rows.observe(el, { childList: true, subtree: true });
        const anchor = new MutationObserver(() => (left += el.style.overflowAnchor === "auto" ? 1 : 0));
        anchor.observe(el, { attributeFilter: ["style"] });
        for (let i = 0; i < 700; i++) {
          say(i % 2 ? "aside" : "chat", `第 ${i} 句`);
          await new Promise((r) => {
            setTimeout(r, 5);
          });
        }
        await new Promise((r) => {
          setTimeout(r, 600);
        });
        rows.disconnect();
        anchor.disconnect();
        return { cuts, left, gap: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) };
      }, groupId);
      if (!got.cuts) return [{ check: "stays at the end", detail: "no older rows were let go of" }];
      if (!got.left && got.gap <= 2) return [];
      return [{ check: "stays at the end", detail: `left it ${got.left} times by itself, now ${got.gap} px above it` }];
    },
  },
];
