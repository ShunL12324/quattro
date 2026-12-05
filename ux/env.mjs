// UX test environments: one isolated daemon + sample project per tester, one shared GUI dev server.
//
//   node ux/env.mjs up <round> [count]   start (default 10 testers); writes <base>/env.json
//   node ux/env.mjs down <round>         stop the round's daemons and browser sessions
//
// Every tester starts like a first launch: an empty data directory (no groups), its own port,
// its own browser session. The GUI is opened as http://localhost:1430/?daemon=<port>.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

const [cmd, roundArg, countArg] = process.argv.slice(2);
if (!["up", "down"].includes(cmd) || !roundArg) {
  console.error("usage: node ux/env.mjs up|down <round> [count]");
  process.exit(2);
}
const round = String(roundArg).padStart(2, "0");
const base = path.join(os.tmpdir(), "quattro-ux", `r${round}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
function detached(command, args, opts, logFile) {
  const out = fs.openSync(logFile, "a");
  const child = spawn(command, args, {
    ...opts,
    detached: true,
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  child.unref();
  return child.pid;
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

async function up() {
  const count = Number(countArg ?? 10);
  if (!fs.existsSync(DAEMON))
    throw new Error(
      `build the daemon first: cargo build --release -p quattro (${DAEMON})`,
    );
  fs.mkdirSync(base, { recursive: true });

  // shared GUI dev server (its own port, independent of `tauri dev`)
  const gui = `http://localhost:${GUI_PORT}/`;
  if (!(await reachable(gui))) {
    detached(
      "pnpm",
      [
        "--dir",
        path.join(ROOT, "apps", "gui"),
        "exec",
        "vite",
        "--port",
        String(GUI_PORT),
        "--strictPort",
      ],
      { shell: true },
      path.join(base, "..", "vite.log"),
    );
    await waitFor(gui, "GUI dev server", 60000);
  }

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
    if (fs.existsSync(cachedModels))
      fs.copyFileSync(cachedModels, path.join(home, "models.json"));
    sampleProject(project);
    const port = BASE_PORT + Number(round) * 20 + k;
    const pid = detached(
      DAEMON,
      ["daemon", "--port", String(port)],
      { env: { ...process.env, QUATTRO_HOME: home } },
      path.join(dir, "daemon.log"),
    );
    testers.push({
      id,
      port,
      pid,
      project,
      session: `ux-r${round}-${id}`,
      url: `${gui}?daemon=${port}`,
    });
  }
  for (const t of testers)
    await waitFor(`http://127.0.0.1:${t.port}/api/groups`, `daemon ${t.id}`);
  const env = { round, base, browserDir: BROWSER_DIR, gui, testers };
  fs.writeFileSync(path.join(base, "env.json"), JSON.stringify(env, null, 2));
  console.log(JSON.stringify(env, null, 2));
}

function down() {
  const file = path.join(base, "env.json");
  if (!fs.existsSync(file))
    return console.log(`nothing to stop for round ${round}`);
  const env = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const t of env.testers) {
    try {
      // the whole tree: the daemon and any engine turn it is still running
      if (process.platform === "win32")
        execFileSync("taskkill", ["/PID", String(t.pid), "/T", "/F"], {
          stdio: "ignore",
        });
      else process.kill(-t.pid);
    } catch {
      /* already gone */
    }
    try {
      execFileSync("playwright-cli", [`-s=${t.session}`, "close"], {
        cwd: BROWSER_DIR,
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

if (cmd === "up") await up();
else down();
