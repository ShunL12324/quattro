// UX test environments: one isolated daemon + sample project per tester, and one frozen build of
// the GUI per round (so changes made during a round never reach the testers).
//
//   node ux/env.mjs up <round> [count]   start (default 10 testers); writes <base>/env.json
//   node ux/env.mjs down <round>         stop the round's daemons and browser sessions
//
// Every tester starts like a first launch: an empty data directory (no groups), its own port,
// its own browser session (headless Chrome). The GUI is opened as http://localhost:1430/?daemon=<port>&token=<token>.
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { pickBrowserChannel, prepareProfile } from "../apps/gui/scripts/browser.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BROWSER_DIR = path.join(ROOT, "ux", ".browser");
const GUI_PORT = 1430;
const BASE_PORT = 47900;
const DAEMON = path.join(
  ROOT,
  "target",
  "release",
  process.platform === "win32" ? "quattro.exe" : "quattro",
);

const sleep = (ms) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

/** Stops a process and everything it started (a daemon and its engine turns, a server). */
export function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-pid, "SIGTERM"); // detached children lead their own process group
  } catch {
    /* already gone */
  }
}

/** Builds a daemon environment stripped of inherited QUATTRO_* variables. */
export function daemonEnv(home, baseEnv = process.env) {
  const env = Object.fromEntries(Object.entries(baseEnv).filter(([k]) => !/^QUATTRO_/i.test(k)));
  env.QUATTRO_HOME = home;
  return env;
}

/** A tester's browser workspace: headless Chrome (or Edge fallback) with a prepared profile so
 * Windows never probes a blank password on launch. Each tester has its own directory, so
 * screenshots and snapshots never mix between testers. */
export function browserConfig(dir, { channel = pickBrowserChannel() } = {}) {
  const playwrightDir = path.join(dir, ".playwright");
  const profileDir = prepareProfile(path.join(playwrightDir, "profile"));
  const config = {
    browser: {
      browserName: "chromium",
      isolated: false,
      userDataDir: profileDir,
      launchOptions: { channel, headless: true, env: {} },
      contextOptions: { viewport: { width: 1280, height: 800 }, locale: "zh-CN" },
    },
  };
  fs.writeFileSync(path.join(playwrightDir, "cli.config.json"), JSON.stringify(config, null, 2));
  return config;
}

async function reachable(url) {
  try {
    const res = await fetch(url);
    return res.ok;
  } catch {
    return false;
  }
}

async function waitFor(url, label, ms = 30000) {
  for (let t = 0; t < ms; t += 500) {
    if (await reachable(url)) return;
    await sleep(500);
  }
  throw new Error(`${label} did not come up at ${url}`);
}

export function detached(command, args, opts, logFile) {
  const out = fs.openSync(logFile, "a");
  try {
    const child = spawn(command, args, {
      ...opts,
      detached: true,
      stdio: ["ignore", out, out],
      windowsHide: true,
    });
    child.unref();
    return child.pid;
  } finally {
    fs.closeSync(out);
  }
}

/** Runs `fn(trackPid)` and stops every tracked PID in reverse order if `fn` throws. */
export async function withPidCleanup(fn, stop = killTree) {
  const pids = [];
  const track = (pid) => {
    if (pid) pids.push(pid);
    return pid;
  };
  try {
    return await fn(track);
  } catch (err) {
    for (const pid of [...pids].reverse()) stop(pid);
    throw err;
  }
}

/** A small, realistic project for the team to work on: a static to-do page in a git repo. */
function sampleProject(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const files = {
    "README.md":
      "# Tiny Todo\n\nA single-page to-do list (plain HTML/CSS/JS). Open index.html in a browser.\n",
    "index.html":
      '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <title>Tiny Todo</title>\n  <link rel="stylesheet" href="style.css">\n</head>\n<body>\n  <h1>Todo</h1>\n  <form id="add"><input id="text" placeholder="What needs doing?"><button>Add</button></form>\n  <ul id="list"></ul>\n  <script src="app.js"></script>\n</body>\n</html>\n',
    "style.css":
      "body { font-family: sans-serif; max-width: 480px; margin: 40px auto; }\nli.done { text-decoration: line-through; color: #888; }\n",
    "app.js":
      'const list = document.getElementById("list");\nconst items = JSON.parse(localStorage.getItem("todos") || "[]");\n\nfunction render() {\n  list.innerHTML = "";\n  items.forEach((it, i) => {\n    const li = document.createElement("li");\n    li.textContent = it.text;\n    if (it.done) li.className = "done";\n    li.onclick = () => { it.done = !it.done; save(); };\n    list.appendChild(li);\n  });\n}\nfunction save() { localStorage.setItem("todos", JSON.stringify(items)); render(); }\n\ndocument.getElementById("add").onsubmit = (e) => {\n  e.preventDefault();\n  const text = document.getElementById("text").value;\n  items.push({ text, done: false }); // TODO: empty input is still added\n  save();\n};\nrender();\n',
  };
  for (const [name, text] of Object.entries(files))
    fs.writeFileSync(path.join(dir, name), text);
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  git("init", "-q");
  git("add", ".");
  git(
    "-c",
    "user.name=owner",
    "-c",
    "user.email=owner@example.com",
    "commit",
    "-qm",
    "initial",
  );
}

async function up(round, base, countArg) {
  const count = Number(countArg ?? 10);
  if (!fs.existsSync(DAEMON))
    throw new Error(
      `build the daemon first: cargo build --release -p quattro (${DAEMON})`,
    );
  fs.mkdirSync(base, { recursive: true });

  // a frozen build of the GUI for this round, served on its own port
  const gui = `http://localhost:${GUI_PORT}/`;
  if (await reachable(gui))
    throw new Error(`port ${GUI_PORT} is busy: stop the previous round first (node ux/env.mjs down <round>)`);
  const guiDir = path.join(base, "gui");
  const appDir = path.join(ROOT, "apps", "gui");
  execFileSync("pnpm", ["exec", "vite", "build", "--outDir", guiDir, "--emptyOutDir"], {
    cwd: appDir,
    stdio: "ignore",
    shell: true,
  });

  const env = await withPidCleanup(async (track) => {
    const guiPid = track(
      detached(
        "pnpm",
        ["exec", "vite", "preview", "--outDir", guiDir, "--port", String(GUI_PORT), "--strictPort"],
        { cwd: appDir, shell: true },
        path.join(base, "gui.log"),
      ),
    );
    await waitFor(gui, "GUI server", 60000);

    const cachedModels = path.join(os.homedir(), ".quattro", "models.json");
    const testers = [];
    for (let k = 1; k <= count; k++) {
      const id = `t${String(k).padStart(2, "0")}`;
      const dir = path.join(base, id);
      const home = path.join(dir, "home");
      const project = path.join(dir, "project");
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(home, { recursive: true });
      // model lists are machine facts, not user state: seed them so pickers do not probe ten times
      if (fs.existsSync(cachedModels)) fs.copyFileSync(cachedModels, path.join(home, "models.json"));
      sampleProject(project);
      // the daemon's API token (it keeps one it finds): the GUI gets it in its URL, watch.mjs from env.json
      const token = crypto.randomBytes(32).toString("hex");
      fs.writeFileSync(path.join(home, "token"), token);
      const port = BASE_PORT + Number(round) * 20 + k;
      const pid = track(
        detached(
          DAEMON,
          ["daemon", "--port", String(port)],
          { env: daemonEnv(home) },
          path.join(dir, "daemon.log"),
        ),
      );
      const session = `ux-r${round}-${id}`;
      const browserDir = path.join(BROWSER_DIR, session);
      fs.rmSync(browserDir, { recursive: true, force: true });
      browserConfig(browserDir);
      testers.push({
        id,
        browserDir,
        port,
        pid,
        project,
        session,
        token,
        url: `${gui}?daemon=${port}&token=${token}`,
      });
    }
    for (const t of testers) await waitFor(`http://127.0.0.1:${t.port}/api/health`, `daemon ${t.id}`);
    const data = { round, base, gui, guiPid, testers };
    fs.writeFileSync(path.join(base, "env.json"), JSON.stringify(data, null, 2));
    return data;
  });
  console.log(JSON.stringify(env, null, 2));
}

function down(round, base) {
  const file = path.join(base, "env.json");
  if (!fs.existsSync(file))
    return console.log(`nothing to stop for round ${round}`);
  const env = JSON.parse(fs.readFileSync(file, "utf8"));
  if (env.guiPid) killTree(env.guiPid);
  for (const t of env.testers) {
    killTree(t.pid);
    try {
      execFileSync("playwright-cli", [`-s=${t.session}`, "close"], {
        cwd: t.browserDir,
        stdio: "ignore",
        shell: true,
      });
    } catch {
      /* not open */
    }
  }
  console.log(
    `round ${round}: stopped ${env.testers.length} testers (data kept in ${base})`,
  );
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isMain) {
  const [cmd, roundArg, countArg] = process.argv.slice(2);
  if (!["up", "down"].includes(cmd) || !roundArg) {
    console.error("usage: node ux/env.mjs up|down <round> [count]");
    process.exit(2);
  }
  const round = String(roundArg).padStart(2, "0");
  const base = path.join(os.tmpdir(), "quattro-ux", `r${round}`);
  if (cmd === "up") await up(round, base, countArg);
  else down(round, base);
}
