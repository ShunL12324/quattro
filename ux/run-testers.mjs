// Runs the round's first-time users: one headless `claude -p --agent ux-tester` per environment,
// all in parallel. Each report lands in ux/rounds/<round>/<tester>.md.
//
//   node ux/run-testers.mjs <round> [note]    (after `node ux/env.mjs up <round>`)
//
// `note` is appended to every prompt (e.g. a time limit for a pilot run).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [roundArg, note = ""] = process.argv.slice(2);
if (!roundArg) {
  console.error("usage: node ux/run-testers.mjs <round> [note]");
  process.exit(2);
}
const round = String(roundArg).padStart(2, "0");
const env = JSON.parse(
  fs.readFileSync(
    path.join(os.tmpdir(), "quattro-ux", `r${round}`, "env.json"),
    "utf8",
  ),
);
const outDir = path.join(ROOT, "ux", "rounds", round);
fs.mkdirSync(outDir, { recursive: true });

const brief = fs.readFileSync(path.join(ROOT, "ux", "brief.md"), "utf8").trim();
const personas = fs
  .readFileSync(path.join(ROOT, "ux", "personas.md"), "utf8")
  .split("\n")
  .map((l) => l.match(/^(\d+)\.\s+(.*)$/))
  .filter(Boolean)
  .map((m) => m[2]);
const browserDir = env.browserDir.replace(/\\/g, "/");
const TIMEOUT_MS = 75 * 60 * 1000;

function prompt(t, k) {
  const run = `cd "${browserDir}" && playwright-cli -s=${t.session}`;
  return [
    brief,
    `你是：${personas[(k - 1) % personas.length]}`,
    `你的项目文件夹：${t.project}（可以让团队在这里干活）`,
    `打开方式：${run} open "${t.url}"`,
    `之后每条命令都用：${run} <command>`,
    note,
  ]
    .filter(Boolean)
    .join("\n");
}

function runOne(t, k) {
  return new Promise((resolve) => {
    const out = path.join(outDir, `${t.id}.md`);
    const log = fs.openSync(path.join(outDir, `${t.id}.log`), "w");
    const args = [
      "-p",
      prompt(t, k),
      "--agent",
      "ux-tester",
      "--permission-mode",
      "dontAsk",
      "--strict-mcp-config",
      "--output-format",
      "text",
    ];
    const child = spawn("claude", args, {
      cwd: ROOT,
      stdio: ["ignore", "pipe", log],
      windowsHide: true,
      shell: false,
    });
    let text = "";
    child.stdout.on("data", (d) => (text += d));
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      fs.writeFileSync(
        out,
        `<!-- ${t.id} · ${personas[(k - 1) % personas.length]} · exit ${code} -->\n\n${text.trim()}\n`,
      );
      console.log(`${t.id} done (exit ${code}) -> ${path.relative(ROOT, out)}`);
      resolve(code);
    });
  });
}

const codes = await Promise.all(env.testers.map((t, i) => runOne(t, i + 1)));
console.log(
  `round ${round}: ${codes.filter((c) => c === 0).length}/${codes.length} testers finished cleanly`,
);
