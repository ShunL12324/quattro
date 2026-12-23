// Layout, keyboard, and Step 2 scenarios for Quattro Next (Home beads & split flow, Post pieces,
// folding, sidebar steps/changes, jump into folded piece, reply to piece, title rule).
const all = (root) => [
  ["overflow", root],
  ["overlap", root],
  ["tables", root],
  ["viewportOverflow", root],
];

async function checks(page, list) {
  return page.evaluate((list) => {
    const out = [];
    const pick = (sel) => [...document.querySelectorAll(sel)].filter(window.__layout.visible);
    for (const [check, sel, ...args] of list) {
      if (check === "viewportOverflow") {
        out.push(...window.__layout.viewportOverflow());
        continue;
      }
      const els = pick(sel);
      if (check === "overflow" || check === "overlap") {
        for (const el of els) out.push(...window.__layout[check](el));
      } else {
        out.push(...window.__layout[check](els, ...args));
      }
    }
    return out;
  }, list);
}

export const SCENARIOS = [
  {
    name: "home: groups, beads, split post flow & keyboard (Tab, Shift+Enter, IME, Enter)",
    run: async ({ page, snap }) => {
      const out = [];
      await page.locator("[data-home]").waitFor({ timeout: 5000 });
      await page.locator('section[data-tone="doing"]').waitFor({ timeout: 5000 });
      await page.locator('section[data-tone="done"]').waitFor({ timeout: 5000 });
      await page.waitForTimeout(150);

      // Verify groups and beads (split posts have .beads; unsplit post #110 has none).
      const homeCheck = await page.evaluate(() => {
        const doingRows = [...document.querySelectorAll('section[data-tone="doing"] button[data-tone="doing"]')];
        const doneRows = [...document.querySelectorAll('section[data-tone="done"] button[data-tone="done"]')];
        const row112 = doingRows.find((el) => el.textContent?.includes("微信也能看到远程电脑"));
        const row110 = doneRows.find((el) => el.textContent?.includes("微信一条消息最长能发多少字"));
        return {
          doing: doingRows.length,
          done: doneRows.length,
          beads112: row112 ? [...row112.querySelectorAll(".beads i")].map((i) => i.getAttribute("data-stage")) : [],
          beads110: row110 ? row110.querySelectorAll(".beads").length : -1,
        };
      });
      if (homeCheck.doing < 1 || homeCheck.done < 1) {
        out.push({ check: "home groups", detail: `expected doing and done posts, got ${JSON.stringify(homeCheck)}` });
      }
      if (homeCheck.beads112.join(",") !== "done,done,doing,doing,waiting") {
        out.push({ check: "home beads", detail: `unexpected #112 beads: ${JSON.stringify(homeCheck.beads112)}` });
      }
      if (homeCheck.beads110 !== 0) {
        out.push({ check: "home beads", detail: `expected unsplit #110 to have 0 beads, got ${homeCheck.beads110}` });
      }

      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // Keyboard: Shift+Enter inserts newline; IME Enter does not send; Tab reaches send button;
      // Enter submits a post containing 「拆」 so fake core runs the 3-piece split script.
      const ta = page.locator('[data-writer="start"] textarea');
      await ta.focus();
      await page.keyboard.type("拆成三步验证");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("second-line");
      const withNewline = await ta.inputValue();
      if (!withNewline.includes("\n")) {
        out.push({ check: "keyboard Shift+Enter", detail: `Shift+Enter did not insert a newline: "${withNewline}"` });
      }

      await ta.evaluate((el) => {
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
      });
      if ((await ta.inputValue()) !== withNewline) {
        out.push({ check: "keyboard IME", detail: "IME composing Enter unexpectedly submitted the draft" });
      }

      await page.keyboard.press("Tab");
      const focusedTag = await page.evaluate(() => document.activeElement?.tagName ?? "");
      if (focusedTag !== "BUTTON") {
        out.push({
          check: "keyboard Tab",
          detail: `Tab from writer textarea landed on ${focusedTag}, expected BUTTON`,
        });
      }

      await ta.focus();
      await page.keyboard.press("Enter");
      if ((await ta.inputValue()) !== "") {
        out.push({ check: "keyboard Enter", detail: "Enter did not submit and clear the start composer" });
      }

      // Wait for fake core to split into 3 pieces and solve the post.
      const solvedSplit = page
        .locator('section[data-tone="done"] button[data-tone="done"]')
        .filter({ hasText: "拆成三步验证" })
        .first();
      await solvedSplit.waitFor({ timeout: 6000 });
      const splitBeads = await solvedSplit.locator(".beads i").count();
      if (splitBeads !== 3) {
        out.push({ check: "split beads", detail: `expected 3 beads on split post, got ${splitBeads}` });
      }

      out.push(...(await snap(await checks(page, all("[data-frame]")))));
      return out;
    },
  },
  {
    name: "post: pieces, folding, sidebar, jump into folded piece (#c4), piece reply & title rule",
    run: async ({ page, snap, base, fake }) => {
      const out = [];
      // 1. Open Post #112 directly (no hash): only piece #7 is open initially; #1, #2, #3, #13 folded.
      await page.goto(`${base}1/112?url=${encodeURIComponent(fake.url)}&token=${encodeURIComponent(fake.token)}`);
      await page.locator("[data-post]").waitFor({ timeout: 5000 });
      await page.locator("section.work").nth(4).waitFor({ timeout: 5000 });
      await page.addScriptTag({
        path: new URL("./checks.js", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      });
      await page.waitForTimeout(150);

      const initial = await page.evaluate(() => {
        const works = [...document.querySelectorAll("section.work")];
        return {
          title: document.querySelector("[data-post] h1")?.textContent?.trim() ?? "",
          opens: works.map((w) => w.getAttribute("data-open")),
          stages: works.map((w) => w.getAttribute("data-stage")),
          c3Present: !!document.querySelector("#c3"),
          c12Present: !!document.querySelector("#c12"),
          steps: document.querySelectorAll("aside button.step").length,
          sideText: document.querySelector("[data-post] aside")?.textContent ?? "",
        };
      });
      if (!initial.title.includes("微信也能看到远程电脑")) {
        out.push({ check: "post open", detail: `unexpected title: "${initial.title}"` });
      }
      if (initial.opens.join(",") !== "false,false,false,true,false") {
        out.push({ check: "initial folding", detail: `expected only #7 open, got ${initial.opens.join(",")}` });
      }
      if (initial.c3Present || !initial.c12Present) {
        out.push({
          check: "folded renders nothing",
          detail: `expected #c3 absent and #c12 present, got c3=${initial.c3Present} c12=${initial.c12Present}`,
        });
      }
      if (initial.steps !== 5 || !initial.sideText.includes("9 个文件") || !initial.sideText.includes("+286")) {
        out.push({ check: "post sidebar", detail: `unexpected sidebar steps=${initial.steps}` });
      }

      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // Reply directly to open piece #7 via its reply Writer.
      const piece7Ta = page.locator('section.work[data-open="true"] [data-writer="reply"] textarea').first();
      await piece7Ta.fill("piece-reply-test");
      await piece7Ta.press("Enter");
      await page
        .locator('section.work[data-open="true"] article[id^="c"]')
        .filter({ hasText: "piece-reply-test" })
        .first()
        .waitFor({ timeout: 5000 });

      // 2. Jump directly to #c4 inside folded piece #3: piece #3 opens, #c4 lights up, @你 renders in #c6.
      await page.goto(`${base}1/112?url=${encodeURIComponent(fake.url)}&token=${encodeURIComponent(fake.token)}#c4`);
      await page.locator("#c4").waitFor({ timeout: 5000 });
      await page.addScriptTag({
        path: new URL("./checks.js", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      });
      await page.waitForTimeout(200);

      const jump = await page.evaluate(() => ({
        work3Open: document.querySelectorAll("section.work")[2]?.getAttribute("data-open"),
        c4Lit: document.querySelector("#c4")?.getAttribute("data-lit"),
        c6You: document.querySelector("#c6 [data-you='true']")?.textContent?.trim() ?? "",
      }));
      if (jump.work3Open !== "true") {
        out.push({ check: "jump into folded piece", detail: `expected work #3 open, got "${jump.work3Open}"` });
      }
      if (jump.c4Lit !== "true") {
        out.push({ check: "address jump", detail: `expected #c4 data-lit="true", got "${jump.c4Lit}"` });
      }
      if (!jump.c6You.startsWith("@")) {
        out.push({ check: "mentions", detail: `expected @mention for boss in #c6, got "${jump.c6You}"` });
      }

      // Click reply on #c4: Escape closes, Enter submits inline reply.
      await page.locator("#c4 button").first().click();
      const inlineTa = page.locator('#c4 ~ ul [data-writer="reply"] textarea');
      await inlineTa.waitFor({ timeout: 3000 });
      await page.keyboard.press("Escape");
      if ((await page.locator('#c4 ~ ul [data-writer="reply"]').count()) !== 0) {
        out.push({ check: "keyboard Escape", detail: "Escape did not close inline reply writer" });
      }

      await page.locator("#c4 button").first().click();
      await inlineTa.waitFor({ timeout: 3000 });
      await inlineTa.fill("inline-reply-test");
      await inlineTa.press("Enter");
      await page
        .locator("#c4 ~ ul article")
        .filter({ hasText: "inline-reply-test" })
        .first()
        .waitFor({ timeout: 5000 });

      // Fold piece #3 via its header, then click sidebar Step #3 to jump back & unfold it.
      await page.locator("section.work").nth(2).locator("button").first().click();
      if ((await page.locator("section.work").nth(2).getAttribute("data-open")) !== "false") {
        out.push({ check: "manual fold", detail: "clicking work #3 header did not fold it" });
      }
      await page.locator("aside button.step").nth(2).click();
      await page.locator("#c3").waitFor({ timeout: 5000 });

      // Reply at the bottom of the post via Writer kind="end".
      const endTa = page.locator('[data-writer="end"] textarea');
      await endTa.fill("bottom-reply-test");
      await endTa.press("Enter");
      await page
        .locator("[data-post] article[id^='c']")
        .filter({ hasText: "bottom-reply-test" })
        .first()
        .waitFor({ timeout: 5000 });

      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // 3. Title rule: Post #109 has body beginning with title -> PostHead omits <h1>.
      await page.goto(`${base}1/109?url=${encodeURIComponent(fake.url)}&token=${encodeURIComponent(fake.token)}`);
      await page.locator("[data-post]").waitFor({ timeout: 5000 });
      await page.addScriptTag({
        path: new URL("./checks.js", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      });
      await page.waitForTimeout(100);
      const h1Count = await page.locator("[data-post] h1").count();
      if (h1Count !== 0) {
        out.push({ check: "title rule", detail: `expected no <h1> when body begins with title, got ${h1Count}` });
      }
      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // Navigate back to Home via the page header back button.
      await page.locator("header[data-tauri-drag-region] button").first().click();
      await page.locator("[data-home]").waitFor({ timeout: 5000 });
      return out;
    },
  },
  {
    name: "members & settings: rows, dialog, keyboard, theme",
    run: async ({ page, snap, base, fake }) => {
      const out = [];
      const open = async (path, ready) => {
        await page.goto(`${base}${path}?url=${encodeURIComponent(fake.url)}&token=${encodeURIComponent(fake.token)}`);
        await page.locator(ready).first().waitFor({ timeout: 5000 });
        await page.addScriptTag({
          path: new URL("./checks.js", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
        });
        await page.waitForTimeout(200);
      };
      const expect = (ok, detail) => ok || out.push({ check: "members & settings", detail });

      await open("1/members", ".member-row");
      const rows = await page.locator(".member-row").count();
      expect(rows >= 6, `expected the standing members, got ${rows}`);
      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // By keyboard: open the first, change what it is for, Enter saves; the focus starts in the first field.
      await page.locator(".member-who button").first().focus();
      await page.keyboard.press("Enter");
      await page.locator("dialog[open]").waitFor({ timeout: 3000 });
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.activeElement?.matches("dialog .input")), "the dialog has no focus");
      out.push(...(await snap(await checks(page, all("dialog")))));
      await page.keyboard.press("Tab");
      await page.keyboard.type("保存与恢复、数据迁移、和另一台电脑同步时谁先谁后，以及这些事的自动测试");
      await page.keyboard.press("Enter");
      await page.locator("dialog").waitFor({ state: "detached", timeout: 3000 });
      await page.locator(".member-who", { hasText: "数据迁移" }).waitFor({ timeout: 3000 });
      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // Escape leaves the new one unmade.
      await page.locator(".page-tools .button").click();
      await page.locator("dialog[open]").waitFor({ timeout: 3000 });
      await page.keyboard.press("Enter");
      out.push(...(await snap(await checks(page, all("dialog")))));
      await page.keyboard.press("Escape");
      await page.locator("dialog").waitFor({ state: "detached", timeout: 3000 });
      expect((await page.locator(".member-row").count()) === rows, "Escape made a member");

      await open("settings", ".ready");
      out.push(...(await snap(await checks(page, all("[data-frame]")))));
      const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
      const other = (await theme()) === "dark" ? "light" : "dark";
      await page.locator(".choice input").first().focus();
      for (let i = 0; i < 2 && (await theme()) !== other; i++) await page.keyboard.press("ArrowRight");
      expect((await theme()) === other, `the arrows did not choose ${other}`);
      await page.reload();
      await page.locator(".ready").first().waitFor({ timeout: 5000 });
      expect((await theme()) === other, "the theme did not hold after a reload");
      return out;
    },
  },
];
