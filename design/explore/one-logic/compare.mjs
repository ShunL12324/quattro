import fs from "node:fs";
import path from "node:path";

const titles = [
  [
    "return",
    "Coming back",
    "Which threads need me, and what came out while I was away?",
    "The tax result is hidden under Closed. The refund question has two places to answer.",
    "The refund question, the expired sign-in and both new results are visible at once.",
  ],
  [
    "steer",
    "Steering",
    "Can I give Hao the next instruction without leaving the chat?",
    "An empty task panel takes up a quarter of the window.",
    "The goal stays with the conversation. The panel stays folded until I ask for it.",
  ],
  [
    "check",
    "Checking a task",
    "Did Chen finish the cart in both languages?",
    "Opening the task hides Chen’s message. The selected task is still inside Finished.",
    "The task opens where I found it. Chen’s message stays in sight, and I can ask about the help pages.",
  ],
  [
    "long",
    "Eight subtasks",
    "Can I check the brief and the work without losing the question?",
    "The parent task and its children occupy both columns.",
    "One expanded row holds the brief and the subtasks. The list scrolls independently of chat.",
  ],
  [
    "ask",
    "One answer",
    "What have we promised customers who ask for a refund?",
    "The task page repeats the question and hides the conversation.",
    "The row shows the promise and leads to the question. I answer once, in chat.",
  ],
  [
    "closed",
    "Closed work",
    "What changed on a small phone?",
    "The same result appears in the thread list, task panel and chat footer.",
    "One result beside the evidence. I can reopen the thread or follow it back to the original conversation.",
  ],
  [
    "main",
    "Main thread",
    "Which project tasks need me, and who leads the conversation?",
    "The project list gives a second place to answer the refund question.",
    "Lin leads. The list names each source thread and takes me to the conversation.",
  ],
  [
    "members",
    "Members",
    "Who is working here, and who else can help?",
    "Members sits among the thread tabs. Answer and Retry are repeated here.",
    "Choose Members under Shop. Names open profiles. Back restores the previous panel.",
  ],
  [
    "knowledge",
    "Knowledge",
    "Where are the payment provider’s fees?",
    "Knowledge shares the task tabs. Its place changes with the available width.",
    "Knowledge stays under Shop. Back restores the previous panel and its scroll position.",
  ],
  [
    "decisions",
    "Decisions",
    "What needs a reply, and what can only I fix?",
    "The questions are here, but the failed sign-in is visible only in the project.",
    "Two questions and one expired sign-in. The source above each leads to its message.",
  ],
];

export async function compare(browser, out, { viewport: { width, height }, suffix, theme, concepts }) {
  const page = await browser.newPage({
    viewport: { width: width * 2 + 112, height: height + 240 },
  });
  for (const [i, [id, label, heading, before, after]] of titles.entries()) {
    if (!(id in concepts)) continue;
    const side = (which, line, file) => {
      const encoded = fs.readFileSync(path.join(out, id + suffix + file + ".png")).toString("base64");
      return `<section><h2>${which}</h2><p>${line}</p><img width="${width}" height="${height}" src="data:image/png;base64,${encoded}"></section>`;
    };
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      *{margin:0; box-sizing:border-box}
      body{background:#f7f7f7;color:#1d1d1d;padding:40px;font-family:Segoe UI,sans-serif}
      header{display:flex;align-items:baseline;gap:32px;margin-bottom:32px}
      h1{font-weight:600;font-size:44px;letter-spacing:-.02em}
      strong{font-size:26px;font-weight:500;color:#606060}
      main{display:flex;gap:32px}
      section{width:${width}px;display:grid;grid-template-columns:auto 1fr;gap:16px 20px;align-items:baseline}
      h2{font-size:28px;font-weight:600}
      p{font-size:${width < 1200 ? 19 : 23}px;color:#525252}
      img{display:block;grid-column:1/-1;box-shadow:0 2px 14px #0000000e}
      ${theme === "dark" ? "body{background:#171717;color:#fafafa} p,strong{color:#bbb}" : ""}
    </style><header><strong>${String(i + 1).padStart(2, "0")}　${label}</strong><h1>${heading}</h1></header>
    <main>${side("Today", before, "-today")}${side("Proposal", after, "-new")}</main>`);
    await page.evaluate(
      async ({ width, height }) => {
        const images = [...document.images];
        await Promise.all(images.map((img) => img.decode()));
        const [left, right] = images.map((img) => img.getBoundingClientRect());
        if (
          images.some(
            (img) =>
              img.naturalWidth !== width ||
              img.naturalHeight !== height ||
              img.width !== width ||
              img.height !== height,
          )
        ) {
          throw new Error("Both views must be full sized.");
        }
        if (left.top !== right.top || right.right > innerWidth || right.bottom > innerHeight) {
          throw new Error("The comparison extends outside the canvas.");
        }
      },
      { width, height },
    );
    await page.screenshot({ path: path.join(out, id + suffix + "-pair.png") });
  }
  await page.close();
}
