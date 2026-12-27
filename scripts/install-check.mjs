// Tries the packages of a release for real: on Windows its setup started as by a double click over the running
// version before it, then removed and installed again; on a Mac the downloaded dmg. It changes the computer it
// runs on, so it runs on GitHub's alone (.github/workflows/install-check.yml gives VERSION and FROM).
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

if (!process.env.GITHUB_ACTIONS) throw new Error("this installs apps: only for GitHub's machines");
const NEW = process.env.VERSION ?? "";
if (!/^\d+\.\d+\.\d+$/.test(NEW)) throw new Error("VERSION like 0.2.0");
const REPO = "ShunL12324/quattro";
const out = path.resolve(process.argv[2]);
const report = path.join(out, "report");
fs.mkdirSync(report, { recursive: true });
const home = path.join(os.homedir(), ".quattro");
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28 }).trim();
const soft = (cmd, ...args) => {
  try {
    return run(cmd, ...args);
  } catch (e) {
    return `(failed) ${e.stdout ?? ""} ${e.stderr ?? e.message}`.trim();
  }
};
const lines = [];
const tell = (line) => {
  console.log(line);
  lines.push(line);
  fs.writeFileSync(path.join(report, "report.md"), lines.join("\n") + "\n");
};
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  tell(`- ${ok ? "PASS" : "**FAIL**"} ${name}${detail === "" ? "" : `: ${detail}`}`);
};
const show = (name, value) => tell(`- ${name}: \`${typeof value === "string" ? value : JSON.stringify(value)}\``);
const until = async (test, ms = 60_000) => {
  const end = Date.now() + ms;
  for (;;) {
    let got;
    try {
      got = await test();
    } catch {
      // not there yet: asked again until the time is up
    }
    if (got || Date.now() > end) return got;
    await sleep(300);
  }
};
/** The latest published version before the one to try. */
const before = () => {
  const older = (a, b) => a.localeCompare(b, "en", { numeric: true }) < 0;
  const list = JSON.parse(
    run("gh", "release", "list", "-R", REPO, "--exclude-drafts", "--exclude-pre-releases", "--json", "tagName"),
  );
  const versions = list.map((r) => r.tagName.replace(/^v/, "")).filter((v) => older(v, NEW));
  return versions.reduce((a, b) => (older(a, b) ? b : a));
};
const download = (version, pattern) => {
  const dir = path.join(out, version);
  run("gh", "release", "download", `v${version}`, "-R", REPO, "-p", pattern, "-D", dir);
  return path.join(dir, fs.readdirSync(dir)[0]);
};
const port = () => JSON.parse(fs.readFileSync(path.join(home, "daemon.json"), "utf8")).port ?? 47821;
const health = async () => (await fetch(`http://127.0.0.1:${port()}/api/health`)).json();
const daemonOf = (version, ms) => until(async () => (await health()).version === version, ms);
async function groups(body) {
  const answer = await fetch(`http://127.0.0.1:${port()}/api/groups`, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${fs.readFileSync(path.join(home, "token"), "utf8").trim()}`,
      "content-type": "application/json",
    },
    body: body && JSON.stringify(body),
  });
  return `${answer.status} ${await answer.text()}`;
}

async function windows() {
  const OLD = process.env.FROM || before();
  const dir = path.join(process.env.LOCALAPPDATA, "Quattro");
  const ps = (script) =>
    run("powershell", "-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`);
  const picture = (name) =>
    ps(
      `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b = [Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${path.join(report, `${name}.png`)}')`,
    );
  const processes = () =>
    ps(`Get-CimInstance Win32_Process | ? { $_.Name -like '*uattro*' } | % { "$($_.ProcessId) $($_.Name) $($_.ExecutablePath)" }`)
      .split(/\r?\n/)
      .filter(Boolean);
  const windowsNow = () =>
    ps(`Get-Process | ? { $_.MainWindowHandle -ne 0 } | % { "$($_.Id) $($_.ProcessName) | $($_.MainWindowTitle)" }`)
      .split(/\r?\n/)
      .filter(Boolean);
  const version = () =>
    ps(`(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Quattro' -EA SilentlyContinue).DisplayVersion`);
  const appPid = () => processes().find((p) => p.includes(" quattro-app.exe "))?.split(" ")[0];
  // what a double click does: the shell opens the file
  const doubleClick = (file) =>
    spawn("powershell", ["-NoProfile", "-Command", `(New-Object -ComObject Shell.Application).ShellExecute('${file}')`], {
      stdio: "ignore",
    });
  const stopSetups = () =>
    ps(`Get-Process | ? { $_.ProcessName -like 'Quattro_*' -or $_.ProcessName -like '*SmartScreen*' } | Stop-Process -Force -EA SilentlyContinue`);
  /** Pictures four times a second beside the check, for what is on the screen only briefly. */
  const film = (name, seconds) =>
    spawn(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b = [Windows.Forms.SystemInformation]::VirtualScreen; for ($n = 10; $n -lt ${10 + seconds * 4}; $n++) { $i = New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save("${path.join(report, name)}-$n.png"); $i.Dispose(); Start-Sleep -Milliseconds 250 }`,
      ],
      { stdio: "ignore" },
    );

  // (the runner's own console would be in the pictures)
  ps(`Add-Type -Name W -Namespace N -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);'; Get-Process WindowsTerminal -EA SilentlyContinue | % { [N.W]::ShowWindow($_.MainWindowHandle, 6) } | Out-Null`);
  tell(`## ${OLD} installed and running`);
  const [oldSetup, newSetup] = [download(OLD, "*_x64-setup.exe"), download(NEW, "*_x64-setup.exe")];
  run(oldSetup, "/S");
  spawn(path.join(dir, "quattro-app.exe"), [], { stdio: "ignore", detached: true }).unref();
  check("it runs", !!(await daemonOf(OLD)));
  await sleep(8000);
  show("a project of its own", await groups({ name: "check-project", cwd: os.homedir(), lead: { engine: "claude" } }));
  picture("1-old-running");
  for (const f of ["other.old", "notes.txt"]) fs.writeFileSync(path.join(dir, f), "not Quattro's");
  const oldPid = appPid();
  show("processes", processes());

  for (const marked of [true, false]) {
    tell(`\n## Double click on the ${NEW} setup, ${marked ? "marked by Windows as downloaded" : "not marked"}`);
    if (marked) fs.writeFileSync(`${newSetup}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
    else ps(`Unblock-File '${newSetup}'`);
    const from = Date.now();
    const seen = new Set();
    if (!marked) {
      film("2-plain", 14);
      await sleep(2500);
    }
    doubleClick(newSetup);
    const done = await until(async () => {
      for (const w of windowsNow()) seen.add(w);
      return version() === NEW && appPid() && appPid() !== oldPid && (await health()).version === NEW;
    }, marked ? 15_000 : 60_000);
    if (marked) picture("2-marked");
    show("windows seen", [...seen]);
    show("seconds", (Date.now() - from) / 1000);
    if (marked && !done) tell("- Windows' own warning comes first, see the picture");
    else check(`updated without a click, new app and new background service run`, !!done, version());
    if (done) break;
    stopSetups();
  }
  await sleep(8000);
  picture("3-updated");
  show("processes", processes());
  show("windows", windowsNow());
  check("the old window is closed", !processes().some((p) => p.startsWith(`${oldPid} `)));
  check("the project is still there", (await groups()).includes("check-project"));
  check("another program's *.old and notes in the folder are left alone", ["other.old", "notes.txt"].every((f) => fs.existsSync(path.join(dir, f))), fs.readdirSync(dir).join(", "));

  tell(`\n## The same setup again (must show its pages)`);
  const running = appPid();
  doubleClick(newSetup);
  await sleep(10_000);
  picture("4-same-version");
  show("windows", windowsNow());
  check("the setup waits for the user", ps(`(Get-Process | ? { $_.ProcessName -like 'Quattro_*' }).Count`) !== "0");
  check("the app was left alone", appPid() === running);
  stopSetups();
  await sleep(2000);

  const links = () =>
    ps(`Get-ChildItem "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs","$env:USERPROFILE\\Desktop" -Recurse -Filter '*Quattro*' -EA SilentlyContinue | % { $_.FullName }`);
  tell(`\n## Removing ${NEW} while it runs`);
  show("shortcuts before", links());
  const usedPort = port();
  spawn(path.join(dir, "uninstall.exe"), ["/S"], { stdio: "ignore" });
  const gone = await until(() => !version(), 60_000);
  check("no longer in the list of installed apps", !!gone);
  const from2 = Date.now();
  const quiet = await until(() => processes().length === 0, 60_000);
  check("app and background service are stopped", !!quiet, quiet ? `${(Date.now() - from2) / 1000} s` : processes().join("; "));
  check("the port is free", !(await fetch(`http://127.0.0.1:${usedPort}/api/health`).then(() => true, () => false)));
  check("the program files are gone", !["quattro.exe", "quattro-app.exe", "uninstall.exe", ".quattro-old"].some((f) => fs.existsSync(path.join(dir, f))), fs.existsSync(dir) ? fs.readdirSync(dir).join(", ") : "folder gone");
  check("another program's files are still there", ["other.old", "notes.txt"].every((f) => fs.existsSync(path.join(dir, f))));
  check("shortcuts are gone", links() === "", links());
  check("the user's data is kept", fs.existsSync(path.join(home, "quattro.db")), fs.readdirSync(home).join(", "));
  picture("5-removed");

  tell(`\n## Installed again after removing`);
  run(newSetup, "/S");
  spawn(path.join(dir, "quattro-app.exe"), [], { stdio: "ignore", detached: true }).unref();
  check("it runs", !!(await daemonOf(NEW)));
  check("the project is back", (await groups()).includes("check-project"));
  await sleep(6000);
  picture("6-again");
}

async function mac() {
  const app = "/Applications/Quattro.app";
  const picture = (name) => soft("screencapture", "-x", path.join(report, `${name}.png`));
  tell(`## The ${NEW} dmg, marked as downloaded, on macOS ${run("sw_vers", "-productVersion")}`);
  const dmg = download(NEW, "*.dmg");
  const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Safari;`;
  run("xattr", "-w", "com.apple.quarantine", mark, dmg);
  const volume = path.join(out, "volume");
  run("hdiutil", "attach", "-nobrowse", "-mountpoint", volume, dmg);
  run("ditto", path.join(volume, "Quattro.app"), app);
  run("hdiutil", "detach", volume);
  run("xattr", "-r", "-w", "com.apple.quarantine", mark, app);
  show("Gatekeeper", soft("sh", "-c", `spctl -a -vv ${app} 2>&1`));
  show("notarization ticket", soft("xcrun", "stapler", "validate", app));
  for (const marked of [true, false]) {
    tell(`\n## Opened ${marked ? "as downloaded" : "after the user agreed (mark removed)"}`);
    if (!marked) {
      // the first start still waits behind the question, and another one would only join it
      for (const name of ["quattro-app", "open", "CoreServicesUIAgent"]) soft("pkill", "-9", "-x", name);
      await until(() => soft("pgrep", "-x", "quattro-app").startsWith("(failed)"), 10_000);
      run("xattr", "-dr", "com.apple.quarantine", app);
    }
    spawn("open", [app], { stdio: "ignore" });
    await sleep(12_000);
    picture(`mac-${marked ? "1-marked" : "2-open"}`);
    const up = await daemonOf(NEW, 40_000);
    if (up || !marked) check("the app and its background service run", !!up);
    else tell("- macOS asks first, see the picture");
    if (up) break;
  }
  await sleep(8000);
  picture("mac-3-running");
  show("processes", soft("sh", "-c", "ps axo pid,command | grep -i quattro.app | grep -v grep"));
  show("groups", await groups().catch(String));
  show("crash reports", soft("sh", "-c", "ls ~/Library/Logs/DiagnosticReports | grep -i quattro || echo none"));
}

try {
  await (process.platform === "darwin" ? mac() : windows());
} catch (e) {
  check("the check itself went through", false, e.stack);
}
process.exit(failed ? 1 : 0);
