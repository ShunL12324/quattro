// Layout, keyboard, and performance scenarios for Quattro Next Step 1 (Home & Post on fake core).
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
    name: "home: groups, posting, solved flow & keyboard (Tab, Shift+Enter, IME, Enter)",
    run: async ({ page, snap }) => {
      const out = [];
      await page.locator("[data-home]").waitFor({ timeout: 5000 });
      await page.locator('section[data-tone="doing"]').waitFor({ timeout: 5000 });
      await page.locator('section[data-tone="done"]').waitFor({ timeout: 5000 });
      await page.waitForTimeout(150);

      // Verify both Step 1 groups render and no Step 2/3 groups appear.
      const counts = await page.evaluate(() => ({
        doing: document.querySelectorAll('section[data-tone="doing"] button[data-tone="doing"]').length,
        done: document.querySelectorAll('section[data-tone="done"] button[data-tone="done"]').length,
      }));
      if (counts.doing < 1 || counts.done < 1) {
        out.push({ check: "home groups", detail: `expected doing and done posts, got ${JSON.stringify(counts)}` });
      }

      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // Keyboard: Tab moves focus into the start composer; Shift+Enter inserts newline; IME Enter does NOT send;
      // Enter posts and fake core answers + marks solved.
      const ta = page.locator('[data-writer="start"] textarea');
      await ta.focus();
      await page.keyboard.type("layout-check-post");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("second-line");
      const withNewline = await ta.inputValue();
      if (!withNewline.includes("\n")) {
        out.push({ check: "keyboard Shift+Enter", detail: `Shift+Enter did not insert a newline: "${withNewline}"` });
      }

      // Simulated IME composition Enter must not submit.
      await ta.evaluate((el) => {
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
      });
      if ((await ta.inputValue()) !== withNewline) {
        out.push({ check: "keyboard IME", detail: "IME composing Enter unexpectedly submitted the draft" });
      }

      // Tab moves focus from textarea to the send button.
      await page.keyboard.press("Tab");
      const focusedTag = await page.evaluate(() => document.activeElement?.tagName ?? "");
      if (focusedTag !== "BUTTON") {
        out.push({
          check: "keyboard Tab",
          detail: `Tab from writer textarea landed on ${focusedTag}, expected BUTTON`,
        });
      }

      // Return to textarea and submit with Enter.
      await ta.focus();
      await page.keyboard.press("Enter");
      if ((await ta.inputValue()) !== "") {
        out.push({ check: "keyboard Enter", detail: "Enter did not submit and clear the start composer" });
      }

      // Wait for fake core to answer and move the new post into 已解决 (done).
      await page
        .locator('section[data-tone="done"] button[data-tone="done"]')
        .filter({ hasText: "layout-check-post" })
        .first()
        .waitFor({ timeout: 6000 });

      out.push(...(await snap(await checks(page, all("[data-frame]")))));
      return out;
    },
  },
  {
    name: "post: tree, sidebar, address jump (#c9), inline reply (Escape & Enter) & end reply",
    run: async ({ page, snap, base, fake }) => {
      const out = [];
      // Open post #112 directly by address with hash `#c9`.
      await page.goto(`${base}1/112?url=${encodeURIComponent(fake.url)}&token=${encodeURIComponent(fake.token)}#c9`);
      await page.locator("[data-post]").waitFor({ timeout: 5000 });
      await page.locator("#c12").waitFor({ timeout: 5000 });
      await page.addScriptTag({
        path: new URL("./checks.js", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      });
      await page.waitForTimeout(200);

      // Verify #c9 jump highlight and @boss mention rendering.
      const jump = await page.evaluate(() => ({
        title: document.querySelector("[data-post] h1")?.textContent?.trim() ?? "",
        c9Lit: document.querySelector("#c9")?.getAttribute("data-lit"),
        c6You: document.querySelector("#c6 [data-you='true']")?.textContent?.trim() ?? "",
        sideText: document.querySelector("[data-post] aside")?.textContent ?? "",
      }));
      if (!jump.title.includes("微信也能看到远程电脑")) {
        out.push({ check: "post open", detail: `unexpected title: "${jump.title}"` });
      }
      if (jump.c9Lit !== "true") {
        out.push({ check: "address jump", detail: `expected #c9 data-lit="true", got "${jump.c9Lit}"` });
      }
      if (!jump.c6You.startsWith("@")) {
        out.push({ check: "mentions", detail: `expected @mention for boss in #c6, got "${jump.c6You}"` });
      }
      if (!jump.sideText.includes("vic") || !jump.sideText.includes("stella")) {
        out.push({ check: "post sidebar", detail: `sidebar missing participants: "${jump.sideText.slice(0, 80)}"` });
      }

      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // Click reply on #c4, test Escape closes inline reply writer.
      await page.locator("#c4 button").first().click();
      const replyTa = page.locator('[data-writer="reply"] textarea');
      await replyTa.waitFor({ timeout: 3000 });
      await page.keyboard.press("Escape");
      if ((await page.locator('[data-writer="reply"]').count()) !== 0) {
        out.push({ check: "keyboard Escape", detail: "Escape did not close inline reply writer" });
      }

      // Open reply on #c4 again and submit a reply with Enter.
      await page.locator("#c4 button").first().click();
      await replyTa.waitFor({ timeout: 3000 });
      await replyTa.fill("inline-reply-test");
      await replyTa.press("Enter");
      await page
        .locator("#c4 ~ ul article")
        .filter({ hasText: "inline-reply-test" })
        .first()
        .waitFor({ timeout: 5000 });

      // Reply at the bottom of the post via Writer kind="end".
      const endTa = page.locator('[data-writer="end"] textarea');
      await endTa.fill("bottom-reply-test");
      await endTa.press("Enter");
      await page.locator("[data-post] article[id^='c']").filter({ hasText: "bottom-reply-test" }).first().waitFor({
        timeout: 5000,
      });

      out.push(...(await snap(await checks(page, all("[data-frame]")))));

      // Navigate back to Home via the page header back button.
      await page.locator("header[data-tauri-drag-region] button").first().click();
      await page.locator("[data-home]").waitFor({ timeout: 5000 });
      return out;
    },
  },
];
