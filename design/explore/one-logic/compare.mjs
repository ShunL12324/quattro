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
];

export async function compare(browser, out) {
  const page = await browser.newPage({ viewport: { width: 2992, height: 1140 } });
  for (const [i, [id, label, heading, before, after]] of titles.entries()) {
    const side = (which, line, file) => {
      const encoded = fs.readFileSync(path.join(out, id + file + ".png")).toString("base64");
      return `<section><h2>${which}</h2><p>${line}</p><img width="1440" height="900" src="data:image/png;base64,${encoded}"></section>`;
    };
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      *{margin:0; box-sizing:border-box}
      body{background:#f7f7f7;color:#1d1d1d;padding:40px;font-family:Segoe UI,sans-serif}
      header{display:flex;align-items:baseline;gap:32px;margin-bottom:32px}
      h1{font-weight:600;font-size:44px;letter-spacing:-.02em}
      strong{font-size:26px;font-weight:500;color:#606060}
      main{display:flex;gap:32px}
      section{display:grid;grid-template-columns:auto 1fr;gap:16px 20px;align-items:baseline}
      h2{font-size:28px;font-weight:600}
      p{font-size:23px;color:#525252}
      img{display:block;grid-column:1/-1;box-shadow:0 2px 14px #0000000e}
    </style><header><strong>${String(i + 1).padStart(2, "0")}　${label}</strong><h1>${heading}</h1></header>
    <main>${side("Today", before, "-today")}${side("Proposal", after, "-new")}</main>`);
    await page.evaluate(async () => {
      const images = [...document.images];
      await Promise.all(images.map((img) => img.decode()));
      const [left, right] = images.map((img) => img.getBoundingClientRect());
      if (left.width !== 1440 || right.width !== 1440 || left.height !== 900 || right.height !== 900) {
        throw new Error("Both views must be full sized.");
      }
      if (left.top !== right.top || right.right > innerWidth || right.bottom > innerHeight) {
        throw new Error("The comparison extends outside the canvas.");
      }
    });
    await page.screenshot({ path: path.join(out, id + "-pair.png") });
  }
  await page.close();
}
