// A throwaway daemon for the layout check (and the chat perf benches): its own home folder and port,
// never the boss's. No turn begins there (--max-running 0), so no engine starts. Stopping the daemon here also ends every process started
// from its home folder, and it is stopped when this script exits on any path (an error, Ctrl+C).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const exe = process.platform === "win32" ? "quattro.exe" : "quattro";

/** `quattro --version` → "0.1.35"; null when it can't be run. */
function versionOf(bin) {
  try {
    return execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 10000 }).trim().split(/\s+/).pop();
  } catch {
    return null;
  }
}

const newer = (a, b) => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++)
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
};

/** The daemon to run: QUATTRO_BIN when set; else, of this repo's release build and the installed
 *  daemon, the one whose version matches the app's, or failing that the newest (a stale release
 *  build in a checkout is skipped then). Returns { bin, version, note }. */
export function findBinary(repo, appVersion) {
  if (process.env.QUATTRO_BIN) {
    const bin = process.env.QUATTRO_BIN;
    if (!fs.existsSync(bin)) throw new Error(`QUATTRO_BIN does not exist: ${bin}`);
    const version = versionOf(bin);
    return { bin, version, note: version === appVersion ? "QUATTRO_BIN" : `QUATTRO_BIN; the app is ${appVersion}` };
  }
  const found = [path.join(repo, "target", "release", exe), path.join(os.homedir(), ".quattro", "bin", exe)]
    .filter((bin) => fs.existsSync(bin))
    .map((bin) => ({ bin, version: versionOf(bin) }))
    .filter((c) => c.version);
  if (!found.length)
    throw new Error("no quattro binary: install Quattro, run `cargo build --release -p quattro`, or set QUATTRO_BIN");
  const exact = found.find((c) => c.version === appVersion);
  if (exact) return { ...exact, note: "matches the app" };
  const best = found.reduce((a, b) => (newer(b.version, a.version) ? b : a));
  const skipped = found.filter((c) => c !== best).map((c) => `${c.bin} (${c.version})`);
  return {
    ...best,
    note: `newest found; the app is ${appVersion}${skipped.length ? `; skipped ${skipped.join(", ")}` : ""}. For an exact match: cargo build --release -p quattro, or set QUATTRO_BIN`,
  };
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

/** Builds the PowerShell command that stops processes referencing `tag`, excluding itself ($PID). */
export function windowsCleanupCommand(tag) {
  return (
    `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${tag}') } | ` +
    "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
  );
}

/** Builds an isolated environment for a throwaway daemon without any inherited QUATTRO_* variables. */
export function daemonEnv(home, port, baseEnv = process.env) {
  const env = Object.fromEntries(Object.entries(baseEnv).filter(([k]) => !/^QUATTRO_/i.test(k)));
  env.QUATTRO_HOME = home;
  env.QUATTRO_PORT = String(port);
  return env;
}

/** Removes `home` with retries for brief Windows file locks, reporting if it still cannot be removed. */
export function removeHome(
  home,
  {
    attempts = 20,
    delayMs = 150,
    rm = (p) => fs.rmSync(p, { recursive: true, force: true }),
    wait = (ms) => execFileSync(process.execPath, ["-e", `setTimeout(()=>{},${ms})`]),
    report = (msg) => console.error(msg),
  } = {},
) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      rm(home);
      return true;
    } catch (e) {
      lastErr = e;
      if (i + 1 < attempts) wait(delayMs);
    }
  }
  report(`failed to remove temporary daemon home ${home}: ${lastErr?.code ?? lastErr?.message ?? String(lastErr)}`);
  return false;
}

/** Ends every process whose command line names `home` (the engine sessions its daemon started: their
 *  settings, temp and work folders are all in it). Not this script: its command line does not. */
function endSessions(home) {
  const tag = path.basename(home);
  if (process.platform === "win32") {
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", windowsCleanupCommand(tag)], {
      stdio: "ignore",
      timeout: 30000,
    });
  } else {
    spawnSync("pkill", ["-f", tag], { stdio: "ignore", timeout: 30000 });
  }
}

function readLogTail(logPath) {
  try {
    const text = fs.readFileSync(logPath, "utf8").trim();
    return text ? `\n${text.slice(-500)}` : "";
  } catch {
    return "";
  }
}

export async function startDaemon(bin, { timeoutMs = 10_000 } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-layout-"));
  const logPath = path.join(home, "daemon.out");
  let child;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    process.off("exit", stop);
    try {
      child?.kill();
    } catch {
      /* already exited */
    }
    endSessions(home);
    // the daemon may hold its files a moment after it exits (Windows)
    removeHome(home);
  };
  try {
    const port = await freePort();
    // a copy of the binary, so the installed one can still be replaced by an update meanwhile
    const copy = path.join(home, exe);
    fs.copyFileSync(bin, copy);
    const env = daemonEnv(home, port);
    const log = fs.openSync(logPath, "w");
    try {
      child = spawn(copy, ["daemon", "--port", String(port), "--max-running", "0"], {
        env,
        stdio: ["ignore", log, log],
      });
    } finally {
      fs.closeSync(log);
    }
    let spawnErr;
    child.on("error", (err) => {
      spawnErr = err;
    });
    const url = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + timeoutMs;
    let healthy = false;
    while (Date.now() < deadline) {
      if (spawnErr) throw new Error(`daemon failed to spawn: ${spawnErr.message}`);
      try {
        if ((await fetch(`${url}/api/health`)).ok) {
          healthy = true;
          break;
        }
      } catch {
        /* not up yet */
      }
      if (child.exitCode !== null) throw new Error(`daemon exited (${child.exitCode})${readLogTail(logPath)}`);
      await new Promise((r) => {
        setTimeout(r, 100);
      });
    }
    if (!healthy) throw new Error(`daemon did not become healthy on :${port}${readLogTail(logPath)}`);
    const tokenFile = path.join(home, "token");
    if (!fs.existsSync(tokenFile))
      throw new Error(`${bin} wrote no token: too old for this app?${readLogTail(logPath)}`);
    const token = fs.readFileSync(tokenFile, "utf8").trim();
    /** Runs the CLI against this daemon as `member` ("boss" for the boss). */
    const cli = (member, args) =>
      execFileSync(copy, args, { env: { ...env, QUATTRO_MEMBER: member }, encoding: "utf8" }).trim();
    // stopped however this script ends: an uncaught error and Ctrl+C end it through `exit`
    process.on("exit", stop);
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(130));
    return { home, port, url, token, cli, stop };
  } catch (err) {
    stop();
    throw err;
  }
}
