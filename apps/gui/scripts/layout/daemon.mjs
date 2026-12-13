// A throwaway daemon for the layout check: its own home folder and port, never the boss's.
// Member turns are capped at 0 (--max-running 0), and the seed never writes as the boss or
// mentions the lead, so no engine ever starts.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const exe = process.platform === "win32" ? "quattro.exe" : "quattro";

/** QUATTRO_BIN, else the release build of this repo, else the installed daemon. */
export function findBinary(repo) {
  const candidates = [
    process.env.QUATTRO_BIN,
    path.join(repo, "target", "release", exe),
    path.join(os.homedir(), ".quattro", "bin", exe),
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error(`no quattro binary: set QUATTRO_BIN or run cargo build --release -p quattro`);
  return found;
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

export async function startDaemon(bin) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-layout-"));
  const port = await freePort();
  // a copy of the binary, so the installed one can still be replaced by an update meanwhile
  const copy = path.join(home, exe);
  fs.copyFileSync(bin, copy);
  const env = { ...process.env, QUATTRO_HOME: home, QUATTRO_PORT: String(port) };
  for (const k of ["QUATTRO_URL", "QUATTRO_TOKEN", "QUATTRO_GROUP", "QUATTRO_MEMBER"]) delete env[k];
  const log = fs.openSync(path.join(home, "daemon.out"), "w");
  const child = spawn(copy, ["daemon", "--port", String(port), "--max-running", "0"], {
    env,
    stdio: ["ignore", log, log],
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (child.exitCode !== null) throw new Error(`daemon exited: see ${home}/daemon.out`);
    await new Promise((r) => setTimeout(r, 100));
  }
  const token = fs.readFileSync(path.join(home, "token"), "utf8").trim();
  /** Runs the CLI against this daemon as `member` ("boss" for the boss). */
  const cli = (member, args) =>
    execFileSync(copy, args, { env: { ...env, QUATTRO_MEMBER: member }, encoding: "utf8" }).trim();
  const stop = () => {
    child.kill();
    // the daemon may hold its files a moment after it exits (Windows)
    for (let i = 0; i < 20; i++) {
      try {
        fs.rmSync(home, { recursive: true, force: true });
        return;
      } catch {
        execFileSync(process.execPath, ["-e", "setTimeout(()=>{},150)"]);
      }
    }
  };
  return { home, port, url, token, cli, stop };
}
