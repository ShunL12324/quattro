// The screens and states the layout check visits. A scenario is { name, run }: `run({ page, L })`
// brings the app into its state and returns findings ({ check, detail, box }). `L(fn, ...args)` calls
// a check from checks.js in the page; selectors are passed as strings and resolved there.
// Add a scenario here for a new screen, or one that returns a finding when something moves
// (a scroll anchor, a press) for a regression.

// every scenario also sweeps its buttons for ink that touches the button's edge (lib button-padding)
const all = (root) => [
  ["overflow", root],
  ["overlap", root],
  ["padded", `${root} :is(.btn, .tool, button)`],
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

const tab = async (page, label) => {
  await page.locator(".panel-tabs:visible [role=tab]").filter({ hasText: label }).first().click();
  await page.waitForTimeout(350);
};

export const SCENARIOS = [
  {
    name: "members, one open while working",
    run: async ({ page, working }) => {
      await tab(page, "任务");
      await page.locator(".member:visible").filter({ hasText: working }).locator(".member-summary").first().click();
      await page.waitForTimeout(700);
      await page.mouse.move(2, 2);
      await page.waitForTimeout(250);
      // the open card keeps the row's corners (boss #6227)
      const rRow = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--r-row").trim(),
      );
      return checks(page, [
        ...all(".team-surface"),
        ["corners", ".member.open", rRow],
        // right column of the card: elapsed time, step count, usage chevron, stop
        [
          "edges",
          ".member.open",
          "right",
          [
            // the time is a fixed, left-aligned column (#card-485): its box edge lines up, not its ink
            "box:.member-state time",
            ".progress-now > :last-child",
            ".run-stats > svg",
            ".member-tools > .btn:last-of-type",
          ],
          "open member card, right edge",
        ],
        // left text column: name, what it does now, section titles and their content
        [
          "edges",
          ".member.open",
          "left",
          [
            ".member-summary b.clip",
            ".progress-now .clip",
            ".changed h4",
            ".changed .clip",
            ".recent h4",
            ".run-stats .fill",
          ],
          "open member card, text left edge",
        ],
        // the open card's icons (the engine mark included) sit on the portrait's axis and draw something
        // (boss #6169: the engine mark looked blank)
        [
          "axis",
          ".member.open",
          ".portrait",
          [".member-model svg", ".progress-now .action svg", ".waiting-for svg", ".member-details svg"],
          "open member card",
        ],
        ["rowHeights", ".member:not(.open) .member-summary", ROW_SCALE],
        ["iconCentre", ".member-summary, .recent-step, .progress-now"],
      ]);
    },
  },
  {
    name: "members, collapsed",
    run: async ({ page }) => {
      await page.keyboard.press("Escape");
      for (const open of await page.locator(".member.open .member-summary:visible").all()) await open.click();
      await page.waitForTimeout(400);
      return checks(page, [
        ...all(".team-surface"),
        ["rowHeights", ".member-summary", ROW_SCALE],
        ["iconCentre", ".member-summary"],
      ]);
    },
  },
  {
    // Every tab's content starts at the same x: the text and icons of its first column (rows
    // draw their hover fill from the tab strip's edge, so their ink sits one row inset in).
    name: "right panel, five tabs share a left edge",
    run: async ({ page, snap }) => {
      const out = [];
      const starts = [];
      for (const label of ["任务", "改动", "文件", "资料", "群设置"]) {
        await tab(page, label);
        starts.push(
          await page.evaluate((label) => {
            const L = window.__layout;
            const strip = [...document.querySelectorAll(".panel-tabs")].find(L.visible);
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
          ["rowHeights", ".task-body, .document, .file, .board-stage-title", ROW_SCALE],
          ["iconCentre", ".task-body, .document, .file"],
        ]);
        out.push(...(await snap(here)).map((x) => ({ ...x, detail: `${label}: ${x.detail}` })));
      }
      const counts = new Map();
      for (const s of starts) counts.set(Math.round(s.x * 2) / 2, (counts.get(Math.round(s.x * 2) / 2) ?? 0) + 1);
      const common = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      for (const s of starts)
        if (Math.abs(s.x - common) > 0.5)
          out.push({
            check: "left edge",
            detail: `${s.label}: content starts at ${s.x.toFixed(1)}, the other tabs at ${common} (${s.who})`,
            box: s.box,
            png: s.png,
          });
      await tab(page, "任务");
      return out;
    },
  },
  {
    name: "task detail",
    run: async ({ page, snap }) => {
      await tab(page, "任务");
      await page.locator(".task-card:visible").first().click();
      await page.waitForTimeout(600);
      const out = await snap(await checks(page, [...all(".reader"), ...all(".panel-col")]));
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
        ["edges", ".event-line.run-notice", "right", [".event-actions"], "failure notice actions"],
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

      // opening a detail in the main-area reader and closing it via the reader's back button
      await tab(page, "资料");
      const doc = page.locator(".panel-tab:visible .document").first();
      const readerBack = page.locator(".reader:visible .reader-head .ib").first();
      if (await doc.count()) {
        await doc.click();
        await readerBack.waitFor();
        await page.waitForTimeout(350);
        await readerBack.click();
        await page.waitForTimeout(450);
        const g1 = await gap();
        if (g1 > 2) out.push({ check: "chat end after reader close", detail: `${g1} px above newest end`, box });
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

        // wide viewport (>=2100px): reader sits beside the chat and narrows/widens the chat column
        if (vp.width >= 1440 && (await doc.count())) {
          await page.setViewportSize({ width: 2200, height: vp.height });
          await page.waitForTimeout(450);
          await doc.click();
          await readerBack.waitFor();
          await page.waitForTimeout(450);
          const g4 = await gap();
          if (g4 > 2)
            out.push({ check: "chat end on side-by-side reader open", detail: `${g4} px above newest end`, box });
          await readerBack.click();
          await page.waitForTimeout(450);
          const g5 = await gap();
          if (g5 > 2)
            out.push({ check: "chat end on side-by-side reader close", detail: `${g5} px above newest end`, box });
          await page.setViewportSize(vp);
          await page.waitForTimeout(450);
        }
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
];
