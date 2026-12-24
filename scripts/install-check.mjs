// Installs, updates and removes real packages of Quattro Next beside the Quattro before it, and tells what it finds.
// It changes the computer it runs on, so it runs on GitHub's alone (.github/workflows/install-check.yml).
//
//   node scripts/install-check.mjs build <out>   three versions of what is here; the last is shown as "Quattro"
//   node scripts/install-check.mjs run <out>     goes through them; report.md and pictures in <out>/report
//
// They are signed with a key made on the spot and look for updates on this computer.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { root, setVersion, versionNow } from "./next-line.mjs";

if (!process.env.GITHUB_ACTIONS) throw new Error("this installs and removes apps: only for GitHub's machines");
const [what, folder] = process.argv.slice(2);
const out = path.resolve(folder);
const report = path.join(out, "report");
fs.mkdirSync(report, { recursive: true });
const mac = process.platform === "darwin";
const LIST = 47931;
const CDP = 9741;
const NEW_NAME = "Quattro";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28 }).trim();

function build() {
  const app = path.join(root, "app");
  const tauri = path.join(app, "node_modules/@tauri-apps/cli/tauri.js");
  const key = path.join(out, "test.key");
  run(process.execPath, tauri, "signer", "generate", "--ci", "-p", "", "-w", key);
  const config = path.join(out, "check.json");
  const updater = {
    pubkey: fs.readFileSync(`${key}.pub`, "utf8").trim(),
    endpoints: [`http://127.0.0.1:${LIST}/next.json`],
    dangerousInsecureTransportProtocol: true,
  };
  const bundle = { targets: mac ? ["app", "dmg"] : ["nsis"], macOS: { signingIdentity: "-" } };
  fs.writeFileSync(config, JSON.stringify({ bundle, plugins: { updater } }));
  const env = {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: fs.readFileSync(key, "utf8"),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "",
  };
  const [x, y, z] = versionNow().split(".").map(Number);
  const made = [0, 1, 2].map((n) => {
    const version = `${x}.${y}.${z + n}`;
    setVersion(version);
    if (n === 2) fs.writeFileSync(path.join(app, "src-tauri/name.json"), `{ "name": "${NEW_NAME}" }\n`);
    const bundles = path.join(root, "target/release/bundle");
    fs.rmSync(bundles, { recursive: true, force: true });
    execFileSync(process.execPath, [path.join(app, "scripts/package.mjs"), "--config", config], {
      cwd: app,
      env,
      stdio: "inherit",
    });
    const to = path.join(out, version);
    fs.mkdirSync(to, { recursive: true });
    for (const dir of mac ? ["dmg", "macos"] : ["nsis"])
      for (const f of fs.readdirSync(path.join(bundles, dir)))
        if (/\.(exe|dmg|gz|sig)$/.test(f)) fs.copyFileSync(path.join(bundles, dir, f), path.join(to, f));
    return version;
  });
  fs.writeFileSync(path.join(out, "versions.json"), JSON.stringify(made));
}

const lines = [];
const tell = (line) => {
  console.log(line);
  lines.push(line);
};
let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed++;
  tell(`- ${ok ? "PASS" : "**FAIL**"} ${name}${detail === "" ? "" : `: ${detail}`}`);
}
const show = (name, value) => tell(`- ${name}: \`${typeof value === "string" ? value : JSON.stringify(value)}\``);
const until = async (test, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await Promise.resolve()
      .then(test)
      .catch(() => undefined);
    if (got || Date.now() > end) return got;
    await sleep(250);
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Every file of a folder with its sum. */
const sums = (dir) =>
  Object.fromEntries(
    (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }) : [])
      .filter((f) => f.isFile())
      .map((f) => path.join(f.parentPath, f.name))
      .map((f) => [path.relative(dir, f), createHash("sha256").update(fs.readFileSync(f)).digest("hex").slice(0, 12)])
      .sort(),
  );
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const home = path.join(os.homedir(), ".quattro-forum");
const oldHome = path.join(os.homedir(), ".quattro");
const core = () => JSON.parse(fs.readFileSync(path.join(home, "core.json"), "utf8"));
const coreOf = (version, ms = 60_000) =>
  until(async () => {
    const c = core();
    if (c.version !== version) return false;
    return (await fetch(`${c.url}/sync`, { headers: { authorization: `Bearer ${c.token}` } })).ok && c;
  }, ms);
async function call(at, body) {
  const { url, token } = core();
  const answer = await fetch(url + at, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (!answer.ok) throw new Error(`${at}: ${answer.status} ${await answer.text()}`);
  return answer.json();
}

let post;
const BODY = "The data of the first version";
async function writeData() {
  const dir = path.join(os.homedir(), "check-project");
  fs.mkdirSync(dir, { recursive: true });
  const project = (await call("/do", { key: "check-project", do: "project", path: dir })).id;
  post = (await call("/do", { key: "check-post", do: "post", project, body: BODY, origin: null })).id;
}
const dataKept = async () => {
  const rows = await call(`/sync?post=${post}`).then((r) => JSON.stringify(r.rows), String);
  check("the data is there", rows.includes(BODY));
};

/** The list and the file of an update, as GitHub would give them. */
function offer(version, platform, file) {
  const asked = [];
  const server = http
    .createServer((q, s) => {
      asked.push(q.url);
      if (q.url !== "/next.json") return s.end(fs.readFileSync(file));
      const signature = fs.readFileSync(`${file}.sig`, "utf8").trim();
      const platforms = { [platform]: { url: `http://127.0.0.1:${LIST}/${path.extname(file)}`, signature } };
      s.end(JSON.stringify({ version, pub_date: new Date().toISOString(), platforms }));
    })
    .listen(LIST, "127.0.0.1");
  return { asked, close: () => (server.close(), server.closeAllConnections()) };
}

const file = (version, end) => {
  const dir = path.join(out, version);
  return path.join(
    dir,
    fs.readdirSync(dir).find((f) => f.endsWith(end)),
  );
};

/** The setup of the Quattro before this one, as it was released last. */
function oldPackage(pattern) {
  const dir = path.join(out, "old");
  fs.rmSync(dir, { recursive: true, force: true });
  run("gh", "release", "download", "-R", "ShunL12324/quattro", "-p", pattern, "-D", dir);
  return path.join(dir, fs.readdirSync(dir)[0]);
}

async function windows([first, second, third]) {
  const local = process.env.LOCALAPPDATA;
  const [oldDir, dir] = [path.join(local, "Quattro"), path.join(local, "Quattro Next")];
  const powershell = (script) => run("powershell", "-NoProfile", "-NonInteractive", "-Command", script);
  const json = (script) => {
    const text = powershell(`[Console]::OutputEncoding = [Text.Encoding]::UTF8; ConvertTo-Json -Compress @(${script})`);
    return text ? [JSON.parse(text)].flat() : [];
  };
  const shortcuts = () =>
    Object.fromEntries(
      json(
        `'Programs','CommonPrograms','DesktopDirectory','CommonDesktopDirectory' | ForEach-Object { Get-ChildItem ([Environment]::GetFolderPath($_)) -Recurse -Filter *uattro*.lnk } | ForEach-Object { @{ name = $_.Directory.Name + '/' + $_.BaseName; target = (New-Object -ComObject WScript.Shell).CreateShortcut($_.FullName).TargetPath } }`,
      )
        .map((s) => [s.name, s.target.replace(local, "")])
        .sort(),
    );
  const installed = () =>
    json(
      `Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -like '*uattro*' -or $_.DisplayName -like '*uattro*' } | ForEach-Object { "$($_.PSChildName) = $($_.DisplayName) $($_.DisplayVersion)" }`,
    ).sort();
  const autostart = () =>
    json(
      `(Get-Item 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').Property | Where-Object { $_ -like '*uattro*' }`,
    );
  const running = () =>
    json(
      `Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'quattro*' } | ForEach-Object { "$($_.ProcessId) $($_.ExecutablePath)" }`,
    );
  const appPid = () =>
    Number(
      running()
        .find((p) => p.endsWith("quattro-next.exe"))
        ?.split(" ")[0],
    );
  const picture = (name) => {
    const to = path.join(report, `${name}.png`);
    powershell(
      `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b = [Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${to}')`,
    );
  };
  const state = () => {
    show("shortcuts", shortcuts());
    show("installed apps", installed());
    show("start with Windows", autostart());
    show("running", running());
  };
  const install = (setup, ...args) => {
    const t = Date.now();
    run(setup, "/S", ...args);
    show("the installer took", `${((Date.now() - t) / 1000).toFixed(1)} s`);
  };
  const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP} --lang=zh-CN` };
  const start = () => spawn(path.join(dir, "quattro-next.exe"), [], { env, stdio: "ignore", detached: true }).unref();

  /** The app's page, through WebView2's debugging port. */
  async function page() {
    const found = await until(async () =>
      (await fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json())).find((p) => p.type === "page"),
    );
    if (!found) return null;
    const socket = new WebSocket(found.webSocketDebuggerUrl);
    await new Promise((r) => (socket.onopen = r));
    const waits = new Map();
    let id = 0;
    socket.onmessage = (m) => {
      const d = JSON.parse(m.data);
      waits.get(d.id)?.(d.result);
    };
    const cmd = (method, params) =>
      Promise.race([
        new Promise((r) => {
          waits.set(++id, r);
          socket.send(JSON.stringify({ id, method, params }));
        }),
        sleep(10_000),
      ]);
    const ev = async (expression) =>
      (await cmd("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }))?.result?.value;
    return {
      ev,
      says: (text, ms) => until(() => ev(`document.body.innerText.includes(${JSON.stringify(text)})`), ms),
      click: (label) =>
        until(() =>
          ev(
            `(() => { const b = [...document.querySelectorAll("button, a")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)})); b?.click(); return !!b })()`,
          ),
        ),
      async picture(name) {
        const shot = await cmd("Page.captureScreenshot", { format: "png" });
        if (shot) fs.writeFileSync(path.join(report, `${name}.png`), Buffer.from(shot.data, "base64"));
      },
      title: () => ev(`window.__TAURI_INTERNALS__.invoke("plugin:window|title", { label: "main" }).catch(String)`),
      close: () => socket.close(),
    };
  }
  /** What must hold of the app before this one, whatever Next does. */
  let old;
  const oldState = () => ({ files: sums(oldDir), daemon: running().filter((p) => p.includes("\\.quattro\\")) });
  const oldKept = () => {
    const now = oldState();
    check("the old app's files are the same", equal(now.files, old.files));
    check("the old app's daemon runs on", equal(now.daemon, old.daemon), now.daemon.join(", "));
    check("the old app's window runs on", alive(oldPid));
    check(
      "the old app's entry is the same",
      installed().some((i) => i === oldEntry),
      oldEntry,
    );
  };

  tell("\n## The old app alone");
  const oldSetup = oldPackage("*_x64-setup.exe");
  install(oldSetup);
  const oldApp = spawn(path.join(oldDir, "quattro-app.exe"), [], { stdio: "ignore", detached: true });
  oldApp.unref();
  const oldPid = oldApp.pid;
  await until(() => running().some((p) => p.includes("\\.quattro\\")));
  await sleep(3000);
  old = oldState();
  const oldEntry = installed()[0];
  state();
  check("it runs", old.daemon.length > 0);

  tell(`\n## ${first} installed beside it`);
  install(file(first, "-setup.exe"));
  show("program folder", Object.keys(sums(dir)));
  start();
  let c = await coreOf(first);
  check("the core comes up", !!c, c?.url);
  let p = await page();
  check("the window comes up", !!(await p?.says("设置")), await p?.title());
  await p?.picture("1-first");
  picture("1-first-screen");
  await writeData();
  state();
  show("data folder", fs.readdirSync(home));
  check("one entry of its own", installed().filter((i) => i.startsWith("Quattro Next =")).length === 1);
  check("does not start with Windows", autostart().length === 0);
  const where = powershell("(Get-Command quattro -ErrorAction SilentlyContinue).Source");
  show("`quattro` outside of members' sessions", where || "none");
  oldKept();

  tell(`\n## ${second} installed over it while it runs`);
  const [before, beforeApp] = [core().pid, appPid()];
  p?.close();
  install(file(second, "-setup.exe"));
  check("the open window was closed for it", !alive(beforeApp));
  check("the core ran on meanwhile", alive(before));
  start();
  c = await coreOf(second);
  check("the new core took over", !!c);
  check("the core before it is gone", await until(() => !alive(before)));
  p = await page();
  await p?.says("设置");
  await dataKept();
  state();
  check("one entry", installed().filter((i) => i.startsWith("Quattro Next =")).length === 1);
  oldKept();

  tell(`\n## ${third} through the updater, now called ${NEW_NAME}`);
  // (the installer opens the app from the desktop's environment, not from this one)
  powershell(
    `[Environment]::SetEnvironmentVariable('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS', '${env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS}', 'User')`,
  );
  const server = offer(third, "windows-x86_64", file(third, "-setup.exe"));
  const [core2, app2] = [core().pid, appPid()];
  await p?.click("设置");
  await p?.click("检查更新");
  check("the settings offer it", !!(await p?.says(`有新版本 ${third}`)));
  await p?.picture("2-offered");
  const t = Date.now();
  await p?.click("更新并重启");
  check("the window closes", !!(await until(() => !alive(app2), 60_000)));
  p?.close();
  picture("3-installing-screen");
  c = await coreOf(third, 120_000);
  check("the new app opened by itself and its core took over", !!c, `${((Date.now() - t) / 1000).toFixed(1)} s`);
  check("the core before it is gone", await until(() => !alive(core2)));
  show("asked", server.asked);
  if (!c) {
    start();
    await coreOf(third);
  }
  p = await page();
  if (!p) {
    tell("- (opened again, to look into the page)");
    if (appPid()) process.kill(appPid());
    await sleep(2000);
    start();
    p = await page();
  }
  await p?.says("设置");
  const title = await p?.title();
  check("the window has the new name", title === NEW_NAME, title);
  await p?.click("设置");
  await p?.click("检查更新");
  check("nothing newer is offered", !!(await p?.says("已经是最新")));
  await p?.picture("4-renamed");
  await dataKept();
  state();
  const links = shortcuts();
  const at = (name) => Object.entries(links).filter(([n]) => n.endsWith(`/${name}`));
  check(
    "its shortcuts have the new name",
    at("Quattro").length > 0 && at("Quattro").every(([, to]) => to.endsWith("quattro-next.exe")),
  );
  check("none has the name before", at("Quattro Next").length === 0);
  check(
    "the old app's are kept as the old version",
    at("Quattro 旧版").length > 0 && at("Quattro 旧版").every(([, to]) => to.endsWith("quattro-app.exe")),
  );
  check("one entry", installed().filter((i) => i.startsWith("Quattro Next =")).length === 1);
  oldKept();

  tell("\n## The old app installed again, as its own update would");
  const next = { files: sums(dir), core: core().pid };
  p?.close();
  install(oldSetup, "/UPDATE");
  state();
  check("Next's files are the same", equal(sums(dir), next.files));
  check("Next's core runs on", alive(next.core) && core().pid === next.core);
  check("the shortcuts are the same", equal(shortcuts(), links));

  tell("\n## Next removed");
  const nextApp = appPid();
  run(path.join(dir, "uninstall.exe"), "/S");
  // (it goes on from a copy of itself)
  await until(() => !fs.existsSync(path.join(dir, "uninstall.exe")));
  await sleep(3000);
  state();
  check("the program is gone", !fs.existsSync(dir), Object.keys(sums(dir)).join(", "));
  check("the window is closed", !alive(nextApp));
  check("the core is stopped", !(await until(() => alive(next.core) === false).then((x) => !x)));
  check("its entry is gone", !installed().some((i) => i.startsWith("Quattro Next =")));
  check("its shortcuts are gone", !Object.values(shortcuts()).some((to) => to.endsWith("quattro-next.exe")));
  check("the data stays", fs.existsSync(path.join(home, "quattro.db")));
  show("data folder", fs.readdirSync(home));
  check("the old app's program is there", fs.existsSync(path.join(oldDir, "quattro-app.exe")));
  check("the old app's data is there", fs.existsSync(oldHome));
  check(
    "the old app's shortcut is there",
    Object.values(shortcuts()).some((to) => to.endsWith("quattro-app.exe")),
  );
}

async function macos([first, second, third]) {
  const [app, oldApp] = ["/Applications/Quattro Next.app", "/Applications/Quattro.app"];
  const put = (dmg) => {
    const at = fs.mkdtempSync(path.join(os.tmpdir(), "dmg-"));
    run("hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", at, dmg);
    const name = fs.readdirSync(at).find((f) => f.endsWith(".app"));
    fs.rmSync(path.join("/Applications", name), { recursive: true, force: true });
    run("ditto", path.join(at, name), path.join("/Applications", name));
    run("hdiutil", "detach", "-force", at);
    return name;
  };
  const running = () =>
    run("ps", "-axo", "pid=,comm=")
      .split("\n")
      .map((p) => p.trim())
      .filter((p) => /quattro/i.test(p));
  const appPid = () =>
    Number(
      running()
        .find((p) => p.endsWith("/quattro-next"))
        ?.split(" ")[0],
    );
  const plist = (key) => run("plutil", "-extract", key, "raw", path.join(app, "Contents/Info.plist"));
  const picture = (name) => {
    try {
      run("screencapture", "-x", path.join(report, `${name}.png`));
    } catch (e) {
      tell(`- no picture: ${e.message}`);
    }
  };
  /** Presses what is called `label` in the window, as a screen reader would. */
  const press = (label) =>
    until(
      () =>
        execFileSync(
          "osascript",
          [
            "-e",
            `tell application "System Events" to tell (first process whose name is "quattro-next")
               repeat with x in (entire contents of window 1)
                 try
                   if (role of x is "AXButton" or role of x is "AXLink") and ((name of x as text) starts with "${label}" or (description of x as text) starts with "${label}") then
                     perform action "AXPress" of x
                     return "pressed"
                   end if
                 end try
               end repeat
             end tell`,
          ],
          { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "inherit"] },
        ).includes("pressed"),
      90_000,
    );
  let old;
  const oldState = () => ({
    files: sums(oldApp),
    running: running().filter((p) => !p.includes("Next") && !p.includes(home)),
  });
  const oldKept = () => {
    const now = oldState();
    check("the old app's files are the same", equal(now.files, old.files));
    check("the old app runs on", equal(now.running, old.running), now.running.join(", "));
  };

  tell("\n## The old app alone");
  put(oldPackage("*_aarch64.dmg"));
  run("open", oldApp);
  await until(() => fs.existsSync(oldHome) && running().length > 1);
  await sleep(5000);
  old = oldState();
  show("running", old.running);

  tell(`\n## ${first} installed beside it`);
  show("in the image", put(file(first, ".dmg")));
  run("open", app);
  check("the core comes up", !!(await coreOf(first)));
  await sleep(4000);
  picture("1-first");
  await writeData();
  show("data folder", fs.readdirSync(home));
  show("running", running());
  oldKept();

  tell(`\n## ${second} put over it while the core runs`);
  const before = core().pid;
  process.kill(appPid());
  await sleep(1500);
  put(file(second, ".dmg"));
  check("the core ran on meanwhile", alive(before));
  run("open", app);
  check("the new core took over", !!(await coreOf(second)));
  check("the core before it is gone", await until(() => !alive(before)));
  await dataKept();
  oldKept();

  tell(`\n## ${third} through the updater, now called ${NEW_NAME}`);
  // (looked for when the app opens)
  const server = offer(third, "darwin-aarch64", file(third, ".app.tar.gz"));
  process.kill(appPid());
  await sleep(1500);
  run("open", app);
  await coreOf(second);
  check("the app asks for the list", !!(await until(() => server.asked.length)));
  await sleep(4000);
  picture("2-offered");
  const app2 = appPid();
  const pressed = (await press("Update ")) && (await press("Update and restart"));
  if (!pressed) {
    tell("- NOT TRIED: the button could not be pressed from outside; put in place by hand instead");
    process.kill(appPid());
    await sleep(1500);
    run("tar", "-xzf", file(third, ".app.tar.gz"), "-C", "/Applications");
    run("open", app);
  }
  check("the core took over", !!(await coreOf(third, 120_000)));
  check("the app opened again", !!(await until(() => appPid() && appPid() !== app2)));
  await sleep(4000);
  picture("3-renamed");
  show("asked", server.asked);
  show("name", [plist("CFBundleName"), plist("CFBundleDisplayName"), plist("CFBundleIdentifier")]);
  check("it has the new name", plist("CFBundleDisplayName") === NEW_NAME);
  check("the same file in Applications", fs.existsSync(app));
  await dataKept();
  oldKept();

  tell("\n## Next removed");
  process.kill(appPid());
  await sleep(1500);
  fs.rmSync(app, { recursive: true });
  check("the data stays", fs.existsSync(path.join(home, "quattro.db")));
  show("running", running());
  oldKept();
}

if (what === "build") build();
else {
  const versions = JSON.parse(fs.readFileSync(path.join(out, "versions.json"), "utf8"));
  tell(`# Quattro Next ${versions[0]} on ${mac ? "macOS" : "Windows"} (${os.release()})`);
  try {
    await (mac ? macos : windows)(versions);
  } catch (e) {
    check("ran to the end", false, e.stack);
  }
  tell(`\n${failed ? `${failed} failed` : "All passed"}`);
  fs.writeFileSync(path.join(report, "report.md"), lines.join("\n") + "\n");
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
  for (const f of ["core.log"])
    if (fs.existsSync(path.join(home, f))) fs.copyFileSync(path.join(home, f), path.join(report, f));
  process.exit(failed ? 1 : 0);
}
