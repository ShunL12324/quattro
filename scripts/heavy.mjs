// The queue of heavy commands (`quattro heavy`) with the real CLI: order, two at once, exit code, a
// killed run, a command inside a command. Its own home; no daemon.
//
//   cargo build -p quattro && node scripts/heavy.mjs [PATH-TO-QUATTRO]
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Stops every still-running child process (and its subtree on Windows), plus any matching job on Unix. */
export function stopChildren(children, jobPath) {
  for (const c of children) {
    if (!c?.pid || c.exitCode !== null || c.signalCode !== null) continue;
    try {
      if (process.platform === "win32")
        spawnSync("taskkill", ["/PID", String(c.pid), "/T", "/F"], { stdio: "ignore" });
      else c.kill("SIGKILL");
    } catch {
      /* already exited */
    }
  }
  if (process.platform !== "win32" && jobPath) spawnSync("pkill", ["-f", jobPath], { stdio: "ignore" });
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isMain) {
  const exe = process.platform === "win32" ? "quattro.exe" : "quattro";
  const bin = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, "..", "target", "debug", exe));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-heavy-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^QUATTRO_/i.test(k)));
  env.QUATTRO_HOME = home;
  const log = path.join(home, "log");
  const sleep = (ms) =>
    new Promise((r) => {
      setTimeout(r, ms);
    });
  const job = path.join(home, "job.mjs");
  fs.writeFileSync(
    job,
    `import fs from "node:fs"; const [name, ms, code] = process.argv.slice(2); const say = (w) => fs.appendFileSync(${JSON.stringify(log)}, name + w + " ");
say("+"); console.log("output of " + name); setTimeout(() => { say("-"); process.exit(Number(code ?? 0)); }, Number(ms));`,
  );
  const children = [];
  const heavy = (member, ...cmd) => {
    const c = spawn(bin, ["heavy", "--", ...cmd], { env: { ...env, QUATTRO_GROUP: "1", QUATTRO_MEMBER: member } });
    children.push(c);
    const run = { c, out: "", err: "" };
    c.stdout.on("data", (d) => (run.out += d));
    c.stderr.on("data", (d) => (run.err += d));
    run.done = new Promise((r) => {
      c.on("error", (err) => {
        run.err += err.message;
        r(null);
      });
      c.on("close", (code) => r(code));
    });
    return run;
  };
  const node = (name, ms, code = 0) => heavy(name, "node", job, name, String(ms), String(code));
  const seen = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split(" ") : []);
  const until = async (f, what) => {
    for (let i = 0; i < 200; i++) {
      if (f()) return;
      await sleep(100);
    }
    throw new Error(`waited too long for ${what}; ${seen()}`);
  };
  let failed = 0;
  const check = (name, ok, saw) => {
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n      saw: ${JSON.stringify(saw)}`}`);
  };
  const queue = () => spawnSync(bin, ["heavy"], { env, encoding: "utf8" }).stdout.trim();
  try {
    const runs = [];
    for (const n of ["a", "b", "c", "d"]) {
      runs.push(node(n, 2500, n === "a" ? 7 : 0));
      await sleep(400);
    }
    const listed = queue();
    const codes = await Promise.all(runs.map((r) => r.done));
    const starts = seen().filter((x) => x.endsWith("+"));
    let most = 0;
    seen().reduce(
      (n, x) => ((most = Math.max(most, n + (x.endsWith("+") ? 1 : -1))), n + (x.endsWith("+") ? 1 : -1)),
      0,
    );
    check("in the order they came, two at most", starts.join() === "a+,b+,c+,d+" && most <= 2, seen());
    check(
      "each has its own exit code and output",
      codes.join() === "7,0,0,0" && runs.every((r, i) => r.out.trim() === `output of ${"abcd"[i]}`),
      [codes, runs.map((r) => r.out)],
    );
    check(
      "who waits is told who is ahead",
      /waiting for a place/.test(runs[3].err) && /c: node job\.mjs/.test(runs[3].err) && /your turn/.test(runs[3].err),
      runs[3].err,
    );
    check("the queue is listed", /a: node job\.mjs a .*running/.test(listed) && /d: .*waiting/.test(listed), listed);
    console.log(`      (${most} at once here: one means memory was short)`);

    fs.rmSync(log);
    const [e, f] = [node("e", 60_000), node("f", 60_000)];
    await until(() => seen().length >= 1 && /waiting|running/.test(queue()), "the first");
    const [g, h] = [node("g", 100), node("h", 100)];
    await sleep(1500);
    g.c.kill("SIGKILL"); // one that waits
    e.c.kill("SIGKILL"); // one that runs, with its command
    f.c.kill("SIGKILL");
    if (process.platform !== "win32") spawnSync("pkill", ["-f", job]);
    check(
      "a killed one, running or waiting, holds nobody up",
      (await Promise.race([h.done, sleep(8000)])) === 0 && !seen().includes("g+") && !seen().includes("e-"),
      seen(),
    );
    check("nothing is left of it", queue().startsWith("no heavy command"), queue());

    const inside = heavy("i", bin, "heavy", "--", bin, "heavy", "--", "node", job, "i", "10", "3");
    check(
      "one inside another does not wait for itself",
      (await Promise.race([inside.done, sleep(8000)])) === 3,
      inside.err,
    );
  } finally {
    stopChildren(children, job);
    await sleep(300);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  process.exit(failed ? 1 : 0);
}
