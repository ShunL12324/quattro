// Runs the round's first-time users: one headless `claude -p --agent ux-tester` per environment,
// all in parallel. Each report lands in ux/rounds/<round>/<tester>.md.
//
//   node ux/run-testers.mjs <round> [note]    (after `node ux/env.mjs up <round>`)
//   UX_PARALLEL=3 (default) — how many testers run at once; the rest wait their turn
//
// `note` is appended to every prompt (e.g. a time limit for a pilot run).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT_MS = 75 * 60 * 1000;

export function runTester({
  command = "claude",
  args,
  cwd = ROOT,
  out,
  logFile,
  header,
  timeoutMs = TIMEOUT_MS,
}) {
  return new Promise((resolve) => {
    const log = fs.openSync(logFile, "w");
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        stdio: ["ignore", "pipe", log],
        windowsHide: true,
        shell: false,
      });
    } finally {
      fs.closeSync(log);
    }
    let text = "";
    let timedOut = false;
    let settled = false;
    child.stdout.on("data", (d) => (text += d));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    const finish = (status, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fs.writeFileSync(out, `<!-- ${header} · ${status} -->\n\n${text.trim()}\n`);
      resolve({ status, ...result });
    };
    child.on("error", (err) => {
      finish(`spawn error: ${err.message}`, {
        ok: false,
        code: null,
        signal: null,
        timedOut: false,
        error: err.message,
      });
    });
    child.on("close", (code, signal) => {
      const status = timedOut
        ? `timed out after ${Math.round(timeoutMs / 60000)}m (exit ${code}${signal ? `, signal ${signal}` : ""})`
        : signal
          ? `exit ${code} (signal ${signal})`
          : `exit ${code}`;
      finish(status, {
        ok: code === 0 && !signal && !timedOut,
        code,
        signal,
        timedOut,
      });
    });
  });
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]).toLowerCase() ===
    fileURLToPath(import.meta.url).toLowerCase();

if (isMain) {
  const [roundArg, note = ""] = process.argv.slice(2);
  if (!roundArg) {
    console.error("usage: node ux/run-testers.mjs <round> [note]");
    process.exit(2);
  }
  const round = String(roundArg).padStart(2, "0");

  // Claude Code skips an agent's own hooks when the repo folder is not trusted; the tester would then
  // have no guard and, under dontAsk, every command denied. Check before spending a round.
  {
    const trust =
      JSON.parse(
        fs.readFileSync(path.join(os.homedir(), ".claude.json"), "utf8"),
      ).projects ?? {};
    const key = Object.keys(trust).find(
      (k) => path.resolve(k).toLowerCase() === ROOT.toLowerCase(),
    );
    if (!key || !trust[key].hasTrustDialogAccepted) {
      console.error(
        `Claude Code does not trust ${ROOT} yet: open it once with \`claude\` there and accept the trust dialog.`,
      );
      process.exit(1);
    }
  }
  const env = JSON.parse(
    fs.readFileSync(
      path.join(os.tmpdir(), "quattro-ux", `r${round}`, "env.json"),
      "utf8",
    ),
  );
  const outDir = path.join(ROOT, "ux", "rounds", round);
  fs.mkdirSync(outDir, { recursive: true });

  const brief = fs
    .readFileSync(path.join(ROOT, "ux", "brief.md"), "utf8")
    .trim();
  const personas = fs
    .readFileSync(path.join(ROOT, "ux", "personas.md"), "utf8")
    .split("\n")
    .map((l) => l.match(/^(\d+)\.\s+(.*)$/))
    .filter(Boolean)
    .map((m) => m[2]);

  const prompt = (t, k) => {
    const run = `cd "${t.browserDir.replace(/\\/g, "/")}" && playwright-cli -s=${t.session}`;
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
  };

  const runOne = async (t, k) => {
    const out = path.join(outDir, `${t.id}.md`);
    const logFile = path.join(outDir, `${t.id}.log`);
    const res = await runTester({
      args: [
        "-p",
        prompt(t, k),
        "--agent",
        "ux-tester",
        "--permission-mode",
        "dontAsk",
        "--strict-mcp-config",
        "--output-format",
        "text",
      ],
      out,
      logFile,
      header: `${t.id} · ${personas[(k - 1) % personas.length]}`,
    });
    console.log(`${t.id} done (${res.status}) -> ${path.relative(ROOT, out)}`);
    return res;
  };

  // a small pool: every tester drives a browser and real engine turns, so they take turns
  const parallel = Math.max(1, Number(process.env.UX_PARALLEL ?? 3));
  const queue = env.testers.map((t, i) => [t, i + 1]);
  const results = [];
  await Promise.all(
    Array.from({ length: parallel }, async () => {
      for (let job = queue.shift(); job; job = queue.shift())
        results.push(await runOne(...job));
    }),
  );
  const passed = results.filter((r) => r.ok).length;
  console.log(
    `round ${round}: ${passed}/${results.length} testers finished cleanly`,
  );
  if (passed !== results.length) process.exitCode = 1;
}
