// Layout, keyboard, and Step 3 scenarios for Quattro Next:
// Home (4 groups with 等你 on top, new comments, halted, beads, search Hits, 「选」 & 「拆」 scripts) and
// Post (pieces, Ask one-click answer, split off empty, PostLinks, fresh marks, Menu stop/resume/join, title rule).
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
    name: "home: 4 groups (等你 on top), new comments, beads, search Hits, 「选」 asking & 「拆」 split",
    run: async ({ page, snap }) => {
      const out = [];
      await page.locator("[data-home]").waitFor({ timeout: 5000 });
      await page.locator('section[data-tone="asking"]').waitFor({ timeout: 5000 });
      await page.locator('section[data-tone="doing"]').waitFor({ timeout: 5000 });
      await page.locator('section[data-tone="done"]').waitFor({ timeout: 5000 });
      await page.waitForTimeout(150);

      const homeCheck = await page.evaluate(() => {
        const tones = [...document.querySelectorAll("[data-home] > section")].map((s) => s.getAttribute("data-tone"));
        const askingRows = [...document.querySelectorAll('section[data-tone="asking"] button.post-row')];
        const doingRows = [...document.querySelectorAll('section[data-tone="doing"] button.post-row')];
        const newsRows = [...document.querySelectorAll('section[data-tone="news"] button.post-row')];
        const row112 = askingRows.find((el) => el.textContent?.includes("微信也能看到远程电脑"));
        const row104 = askingRows.find((el) => el.textContent?.includes("安装包再小一些"));
        const row106 = doingRows.find((el) => el.textContent?.includes("任务完成后，要不要自动清理临时文件"));
        const row110 = newsRows.find((el) => el.textContent?.includes("微信一条消息最长能发多少字"));
        return {
          tones,
          news112: row112?.getAttribute("data-news"),
          beads112: row112 ? [...row112.querySelectorAll(".beads i")].map((i) => i.getAttribute("data-stage")) : [],
          halted104: row104?.textContent?.includes("已停下") ?? false,
          retrying106: (row106?.textContent?.includes("连不上服务") && row106?.textContent?.includes("再试")) ?? false,
          beads110: row110 ? row110.querySelectorAll(".beads").length : -1,
        };
      });
      if (homeCheck.tones.join(",") !== "asking,news,doing,done") {
        out.push({ check: "home groups", detail: `expected asking,news,doing,done, got ${homeCheck.tones.join(",")}` });
      }
      if (homeCheck.news112 !== "true") {
        out.push({ check: "home news", detail: `expected #112 data-news="true", got "${homeCheck.news112}"` });
      }
      if (homeCheck.beads112.join(",") !== "done,done,asking,doing,waiting") {
        out.push({ check: "home beads", detail: `unexpected #112 beads: ${JSON.stringify(homeCheck.beads112)}` });
      }
      if (!homeCheck.halted104) {
        out.push({ check: "home halted", detail: "expected halted reason on #104" });
      }
      if (!homeCheck.retrying106) {
        out.push({ check: "home retry_at", detail: "expected retry_at line on #106 in doing group" });
      }
      if (homeCheck.beads110 !== 0) {
        out.push({ check: "home beads", detail: `expected unsplit #110 to have 0 beads, got ${homeCheck.beads110}` });
      }

      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // Search replaces the lists with Hit rows and Escape clears back to lists.
      const search = page.locator("input.search");
      await search.fill("微信");
      await page.locator("button.hit").first().waitFor({ timeout: 5000 });
      if ((await page.locator("[data-home] > section").count()) !== 0) {
        out.push({ check: "home search", detail: "expected PostGroups hidden while search has words" });
      }
      out.push(...(await snap(await checks(page, all("[data-frame]")))));
      await search.press("Escape");
      await page.locator('section[data-tone="asking"]').waitFor({ timeout: 5000 });

      // Post with 「选」 triggers fake core asking back -> lands in 等你.
      const ta = page.locator('[data-writer="start"] textarea');
      await ta.focus();
      await page.keyboard.type("选一个方案吧");
      await page.keyboard.press("Enter");
      await page
        .locator('section[data-tone="asking"] button.post-row')
        .filter({ hasText: "选一个方案吧" })
        .first()
        .waitFor({ timeout: 6000 });

      // Keyboard Shift+Enter, IME, Tab, Enter with 「拆」 triggers 3-piece split script -> solved with 3 beads, in 有新的 with its members' comments.
      await ta.focus();
      await page.keyboard.type("拆成三步验证");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("second-line");
      const withNewline = await ta.inputValue();
      if (!withNewline.includes("\n")) {
        out.push({ check: "keyboard Shift+Enter", detail: `Shift+Enter did not insert newline: "${withNewline}"` });
      }
      await ta.evaluate((el) => {
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
      });
      if ((await ta.inputValue()) !== withNewline) {
        out.push({ check: "keyboard IME", detail: "IME composing Enter unexpectedly submitted" });
      }
      await ta.press("Enter");

      const solvedSplit = page
        .locator('section[data-tone="news"] button.post-row')
        .filter({ hasText: "拆成三步验证" })
        .first();
      await solvedSplit.waitFor({ timeout: 6000 });
      if ((await solvedSplit.locator(".beads i").count()) !== 3) {
        out.push({ check: "split beads", detail: "expected 3 beads on split post" });
      }
      // (rows glide to their new group)
      await page.waitForFunction(() => !document.getAnimations().some((a) => a.id === "slide"));

      out.push(...(await snap(await checks(page, all("[data-frame]")))));
      return out;
    },
  },
  {
    name: "post: Ask answer, split off empty, PostLinks, fresh marks, Menu stop/join & title rule",
    run: async ({ page, snap, base, fake }) => {
      const out = [];
      // 1. Open Post #112 directly: #3 (asking) & #7 (boss wrote #9) open; #1, #2, #13 folded; #13 has fresh mark.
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
          work13Fresh: works[4]?.querySelector(".work-head")?.getAttribute("data-fresh"),
          c12Fresh: document.querySelector("#c12")?.getAttribute("data-fresh"),
          c5Link: document.querySelector("#c5 .post-link")?.textContent ?? "",
          askOptions: document.querySelectorAll("#c6 .ask .options > button").length,
          steps: document.querySelectorAll("aside button.step").length,
          sideText: document.querySelector("[data-post] aside")?.textContent ?? "",
        };
      });
      if (!initial.title.includes("微信也能看到远程电脑")) {
        out.push({ check: "post open", detail: `unexpected title: "${initial.title}"` });
      }
      if (initial.opens.join(",") !== "false,false,true,true,false") {
        out.push({ check: "initial folding", detail: `expected #3 and #7 open, got ${initial.opens.join(",")}` });
      }
      if (initial.work13Fresh !== "true" || initial.c12Fresh !== "true") {
        out.push({
          check: "fresh marks",
          detail: `expected fresh on folded #13 and #c12, got work13=${initial.work13Fresh} c12=${initial.c12Fresh}`,
        });
      }
      if (!initial.c5Link.includes("#113") || !initial.sideText.includes("#113")) {
        out.push({ check: "post links", detail: `expected #113 link under #c5 and in sidebar` });
      }
      if (initial.askOptions !== 2) {
        out.push({ check: "Ask options", detail: `expected 2 Ask options under #c6, got ${initial.askOptions}` });
      }
      if (initial.steps !== 5 || !initial.sideText.includes("9 个文件")) {
        out.push({ check: "post sidebar", detail: `unexpected sidebar steps=${initial.steps}` });
      }

      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // Answer Question #6 with one click on option 0.
      await page.locator("#c6 .ask .options > button").first().click();
      await page.locator("#c6 [data-picked]").waitFor({ timeout: 5000 });

      // Split off #c8 with empty body: stays on #112 and new PostLink appears under #c8.
      await page.locator("#c8 header button").filter({ hasText: "另开一帖" }).click();
      const splitTa = page.locator('#c8 ~ ul [data-writer="reply"] textarea');
      await splitTa.waitFor({ timeout: 3000 });
      await splitTa.press("Enter");
      await page.locator("#c8 .post-link").first().waitFor({ timeout: 5000 });

      // Stop piece #7 alone, verify stopped status in opened view & row, check layout, then resume it.
      const work7 = page.locator("section.work").nth(3);
      await work7.locator(".work-bar > .button").click();
      await work7.locator('.work-body > [role="status"]').waitFor({ timeout: 5000 });
      out.push(...(await snap(await checks(page, all("[data-frame]")))));
      await work7.locator('.work-body > [role="status"] .button').click();
      await page.waitForFunction(
        () => document.querySelectorAll("section.work")[3]?.getAttribute("data-stopped") === null,
        { timeout: 5000 },
      );

      // Jump to folded piece #1 via sidebar Step #1 -> unfolds #1 and lights #c1.
      await page.locator("aside button.step").first().click();
      await page.locator("#c1").waitFor({ timeout: 5000 });
      await page.waitForTimeout(250);

      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // 2. Open Post #113 -> shows origin link to #112, test Menu stop & join search.
      await page.goto(`${base}1/113?url=${encodeURIComponent(fake.url)}&token=${encodeURIComponent(fake.token)}`);
      await page.locator("[data-post]").waitFor({ timeout: 5000 });
      await page.addScriptTag({
        path: new URL("./checks.js", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      });
      await page.waitForTimeout(150);
      const origin113 = await page.locator("[data-post] > article > header .post-link").first().textContent();
      if (!origin113?.includes("#112")) {
        out.push({ check: "origin link", detail: `expected #112 origin link on #113, got "${origin113}"` });
      }

      // Open Menu -> Join keeps menu open and focuses Search.
      await page.locator('button[aria-haspopup="menu"]').click();
      await page.locator('[role="menuitem"]').filter({ hasText: "并到另一帖" }).click();
      await page.locator(".menu-panel input.search").waitFor({ timeout: 3000 });
      await page.locator(".menu-panel input.search").fill("远程电脑");
      await page.locator(".menu-panel button.hit").first().waitFor({ timeout: 5000 });
      out.push(...(await snap(await checks(page, all("[data-frame]")))));
      await page.locator(".menu-panel button.hit").first().click();
      await page.waitForTimeout(200);
      if ((await page.locator("[data-post] > article > header .post-link").count()) < 2) {
        out.push({ check: "join link", detail: "expected joined PostLink under #113 text after joining" });
      }

      // 3. Retrying post #106: calm status line above writer with Try now button that clears it.
      await page.goto(`${base}1/106?url=${encodeURIComponent(fake.url)}&token=${encodeURIComponent(fake.token)}`);
      await page.locator('[data-post] [role="status"][data-tone="calm"]').waitFor({ timeout: 5000 });
      await page.addScriptTag({
        path: new URL("./checks.js", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      });
      await page.waitForTimeout(150);
      out.push(...(await snap(await checks(page, all("[data-frame]")))));
      await page
        .locator('[data-post] [role="status"][data-tone="calm"] button')
        .filter({ hasText: "现在就试" })
        .click();
      await page.locator('[data-post] [role="status"][data-tone="calm"]').waitFor({ state: "detached", timeout: 5000 });

      // 4. Title rule: Post #109 omits <h1> when body begins with title.
      await page.goto(`${base}1/109?url=${encodeURIComponent(fake.url)}&token=${encodeURIComponent(fake.token)}`);
      await page.locator("[data-post]").waitFor({ timeout: 5000 });
      await page.addScriptTag({
        path: new URL("./checks.js", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      });
      await page.waitForTimeout(100);
      if ((await page.locator("[data-post] h1").count()) !== 0) {
        out.push({ check: "title rule", detail: "expected no <h1> when body begins with title" });
      }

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
      await page.locator(".dialog").waitFor({ timeout: 3000 });
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.activeElement?.matches(".dialog .input")), "the dialog has no focus");
      out.push(...(await snap(await checks(page, all(".dialog")))));
      await page.keyboard.press("Tab");
      await page.keyboard.type("保存与恢复、数据迁移、和另一台电脑同步时谁先谁后，以及这些事的自动测试");
      await page.keyboard.press("Enter");
      await page.locator(".dialog").waitFor({ state: "detached", timeout: 3000 });
      await page.locator(".member-who", { hasText: "数据迁移" }).waitFor({ timeout: 3000 });
      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // Escape leaves the new one unmade.
      await page.locator(".page-tools .button").click();
      await page.locator(".dialog").waitFor({ timeout: 3000 });
      await page.keyboard.press("Enter");
      out.push(...(await snap(await checks(page, all(".dialog")))));
      await page.keyboard.press("Escape");
      await page.locator(".dialog").waitFor({ state: "detached", timeout: 3000 });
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
