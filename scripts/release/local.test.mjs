// The release steps against a small repository and made-up keys: GitHub, the Mac and downloads are
// played by this file, so nothing leaves the computer.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign as ed25519 } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { signatureProblem } from "./signature.mjs";
import { buildEnv, feedFiles, fileNames, newer, release } from "./steps.mjs";

const V = "0.1.7";
const REPO = "someone/thing";
const CONFIG = "apps/gui/src-tauri/tauri.conf.json";
const names = fileNames(V);
const uploads = [names.setup, `${names.setup}.sig`, names.archive, `${names.archive}.sig`, names.dmg, names.feed];
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "quattro-release-test-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));

const base64 = (text) => Buffer.from(text).toString("base64");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** A key pair and signatures in minisign's form, as Tauri writes them. */
function maker(id) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const keyId = Buffer.alloc(8, id);
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const packed = Buffer.concat([Buffer.from("Ed"), keyId, raw]).toString("base64");
  return {
    pubkey: base64(`untrusted comment: public\n${packed}\n`),
    sign(bytes, comment) {
      const sig = ed25519(null, createHash("blake2b512").update(bytes).digest(), privateKey);
      const global = ed25519(null, Buffer.concat([sig, Buffer.from(comment)]), privateKey);
      const line = Buffer.concat([Buffer.from("ED"), keyId, sig]).toString("base64");
      return base64(`untrusted comment: x\n${line}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`);
    },
  };
}
const trusted = maker(1);
const other = maker(2);
const comment = (file, version = V) => `timestamp:1\tfile:${file}\tversion:${version}`;

const root = path.join(tmp, "repo");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
fs.mkdirSync(path.join(root, path.dirname(CONFIG)), { recursive: true });
execFileSync("git", ["init", "-q", "--bare", path.join(tmp, "origin.git")]);
git("init", "-q", "-b", "stable");
for (const [key, value] of Object.entries({
  "user.name": "t",
  "user.email": "t@example.invalid",
  "commit.gpgsign": "false",
  "tag.gpgsign": "false",
  "core.hooksPath": path.join(tmp, "no-hooks"),
}))
  git("config", key, value);
const app = (version, pubkey) =>
  JSON.stringify({
    version,
    plugins: { updater: { pubkey, endpoints: [`https://github.com/${REPO}/releases/latest/download/latest.json`] } },
  });
fs.writeFileSync(path.join(root, CONFIG), app(V, trusted.pubkey));
fs.writeFileSync(path.join(root, ".gitignore"), "target\n");
git("add", "-A");
git("commit", "-qm", "release");
git("tag", `v${V}`);
git("remote", "add", "origin", path.join(tmp, "origin.git"));
git("push", "-q", "origin", "stable", `v${V}`);

let count = 0;
/** A release in a folder of its own. `web`: what an address gives; `calls`: every program that was asked. */
function setup({ latest = "v0.1.6", latestKey = trusted.pubkey, signer = trusted, version = V, macHost } = {}) {
  const work = path.join(tmp, `work${++count}`);
  const updaterKey = path.join(tmp, "old.key");
  fs.writeFileSync(updaterKey, "PRIVATE-KEY-TEXT");
  const passwordFile = path.join(tmp, "password");
  fs.writeFileSync(passwordFile, "PASSWORD-TEXT\n");
  const calls = [];
  const logs = [];
  const github = { releases: [] };
  const web = new Map();
  const run = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, opts });
    if (cmd === "git") return execFileSync("git", args, { cwd: opts.cwd ?? root, encoding: "utf8" });
    if (cmd === "ssh") return args[0] === "-G" ? "user me\nhostname usual.example\n" : "";
    if (cmd === "scp") return "";
    if (cmd === "curl") {
      const url = args.at(-1);
      if (!web.has(url)) throw new Error(`404 ${url}`);
      fs.writeFileSync(args[args.indexOf("-o") + 1], web.get(url));
      return "";
    }
    if (cmd === process.execPath) {
      const file = args.at(-1);
      fs.writeFileSync(`${file}.sig`, signer.sign(fs.readFileSync(file), comment(path.basename(file))));
      return "";
    }
    assert.equal(cmd, "gh");
    if (args[0] === "release") {
      const files = args.filter((a) => path.isAbsolute(a) && uploads.includes(path.basename(a)));
      const assets = files.map((f) => ({
        name: path.basename(f),
        state: "uploaded",
        digest: `sha256:${sha256(fs.readFileSync(f))}`,
      }));
      github.releases.push({ id: 5, tag_name: args[2], draft: args.includes("--draft"), assets });
      return "";
    }
    if (args.includes("PATCH")) {
      github.releases[0].draft = false;
      return "";
    }
    const url = args.find((a) => a.startsWith("repos/"));
    if (url.includes("/contents/")) return app(latest.slice(1), latestKey);
    if (url.endsWith("/latest")) return JSON.stringify({ tag_name: latest });
    if (url.endsWith("/5")) return JSON.stringify(github.releases[0]);
    return github.releases.map((r) => JSON.stringify(r)).join("\n");
  };
  const settings = {
    work,
    updaterKey,
    updaterKeyPasswordFile: passwordFile,
    mac: { host: "a-mac", env: "~/it's here", team: "ABCDE12345" },
  };
  const steps = release({
    root,
    settings,
    version,
    macHost,
    run,
    log: (line) => logs.push(line),
    env: {},
    wait: async () => {},
  });
  const file = (name) => path.join(work, version, "files", name);
  return { steps, settings, calls, logs, github, web, work, file, folder: path.join(work, version) };
}

/** Puts files into a folder as if somebody had built them. */
function built(dir = path.join(tmp, `built${++count}`)) {
  fs.mkdirSync(dir, { recursive: true });
  return [names.setup, names.archive, names.dmg].map((name) => {
    fs.writeFileSync(path.join(dir, name), `bytes of ${name}`);
    return path.join(dir, name);
  });
}

/** The CLI that signs is looked for on disk. */
const cli = path.join(root, "apps/gui/node_modules/@tauri-apps/cli/tauri.js");
fs.mkdirSync(path.dirname(cli), { recursive: true });
fs.writeFileSync(cli, "");
fs.appendFileSync(path.join(root, ".git/info/exclude"), "node_modules\n");

const notes = path.join(tmp, "notes.md");
fs.writeFileSync(notes, "What is new");

function ready(options) {
  const r = setup(options);
  r.steps.add({ files: built() });
  r.steps["mac-check"]();
  r.steps.sign();
  r.steps.feed();
  return r;
}

/** What users would get once this release is public. */
function online(r, address = (name) => `https://github.com/${REPO}/releases/download/v${V}/${name}`) {
  for (const name of uploads)
    r.web.set(`https://github.com/${REPO}/releases/download/v${V}/${name}`, fs.readFileSync(r.file(name)));
  const feed = JSON.parse(fs.readFileSync(r.file(names.feed), "utf8"));
  for (const p of Object.values(feed.platforms)) {
    const name = path.posix.basename(p.url);
    p.url = address(name);
    r.web.set(p.url, fs.readFileSync(r.file(name)));
  }
  const feedUrl = `https://github.com/${REPO}/releases/latest/download/latest.json`;
  r.web.set(feedUrl, `${JSON.stringify(feed, null, 2)}\n`);
  return { feed, feedUrl };
}

test("a signature counts only for its file, name, version and key", () => {
  const bytes = Buffer.from("app");
  const about = { bytes, pubkey: trusted.pubkey, names: ["a_0.1.7_x"], version: V };
  const problem = (signature, more) => signatureProblem({ ...about, signature, ...more });
  const good = trusted.sign(bytes, comment("a_0.1.7_x"));
  assert.equal(problem(good), null);
  assert.equal(problem(trusted.sign(bytes, "timestamp:1\tfile:a_0.1.7_x")), null, "older: version in the name only");
  assert.match(problem(good, { bytes: Buffer.from("App") }), /does not belong/);
  assert.match(problem(good, { names: ["b"] }), /made for a_/);
  assert.match(problem(trusted.sign(bytes, comment("a_0.1.7_x", "0.1.6"))), /not made for version/);
  assert.match(
    problem(trusted.sign(bytes, "timestamp:1\tfile:Quattro.app.tar.gz"), { names: ["Quattro.app.tar.gz"] }),
    /version/,
  );
  assert.match(problem(other.sign(bytes, comment("a_0.1.7_x"))), /another key/);
  const changed = base64(Buffer.from(good, "base64").toString().replace("timestamp:1", "timestamp:2"));
  assert.match(problem(changed), /comment was changed/);
  assert.match(problem("bm90aGluZw=="), /not an updater signature/);
});

test("a build gets no keys, no member's variables and no other target folder", () => {
  const env = buildEnv({
    PATH: "p",
    TAURI_SIGNING_PRIVATE_KEY: "k",
    APPLE_API_KEY: "a",
    QUATTRO_TOKEN: "t",
    CARGO_TARGET_DIR: "d",
    CARGO_HOME: "h",
  });
  assert.deepEqual(env, { PATH: "p", CARGO_HOME: "h", CI: "true" });
});

test("versions are compared as numbers", () => {
  assert.ok(newer("0.1.120", "v0.1.99"));
  assert.ok(!newer("0.1.99", "v0.1.120"));
  assert.ok(!newer("0.1.99", "v0.1.99"));
});

test("only a released line's version, and no work folder inside the repository", () => {
  assert.throws(() => setup({ version: "0.2.0" }), /0\.1\.x/);
  assert.throws(() => setup({ version: "../x" }), /0\.1\.x/);
  const options = { version: V, root, run: () => "", log: () => {} };
  assert.throws(() => release({ ...options, settings: { work: path.join(root, "out") } }), /outside/);
  assert.throws(() => release({ ...options, settings: { work: "out" } }), /absolute/);
});

test("from built files to a public release, one step at a time", async () => {
  const r = ready();
  const feed = JSON.parse(fs.readFileSync(r.file(names.feed), "utf8"));
  assert.deepEqual(Object.keys(feed), ["version", "notes", "pub_date", "platforms"]);
  assert.deepEqual(Object.keys(feed.platforms), [
    "windows-x86_64",
    "windows-x86_64-nsis",
    "darwin-aarch64",
    "darwin-aarch64-app",
  ]);
  r.steps.draft({ notes });
  assert.equal(r.github.releases[0].draft, true);
  assert.throws(() => r.steps.draft({ notes }), /has a release for v0\.1\.7 already/);

  await r.steps.publish({});
  assert.equal(r.github.releases[0].draft, true, "without --yes nothing is published");
  online(r);
  await r.steps.publish({ yes: true });
  assert.equal(r.github.releases[0].draft, false);
  assert.match(r.logs.at(-1), /^VERIFIED v0\.1\.7.*6 compared/);
  await assert.rejects(r.steps.publish({ yes: true }), /public already/);
});

test("the key and its password are never in arguments or output, and reach only the signer", () => {
  const r = ready();
  const said = JSON.stringify([r.logs, r.calls.map((c) => c.args)]);
  assert.doesNotMatch(said, /PRIVATE-KEY-TEXT|PASSWORD-TEXT/);
  const withPassword = r.calls.filter((c) => JSON.stringify(c.opts.env ?? {}).includes("PASSWORD-TEXT"));
  assert.equal(withPassword.length, 2);
  assert.ok(withPassword.every((c) => c.args.includes("signer")));
});

test("signatures made elsewhere need no key, and wrong ones stop", () => {
  const r = setup();
  const files = built();
  const dir = path.dirname(files[0]);
  const sigs = [names.setup, names.archive].map((name) => {
    // GitHub's build signs the archive under its first name
    const called = name === names.archive ? "Quattro.app.tar.gz" : name;
    fs.writeFileSync(path.join(dir, `${name}.sig`), trusted.sign(`bytes of ${name}`, comment(called)));
    return path.join(dir, `${name}.sig`);
  });
  fs.rmSync(r.settings.updaterKey);
  r.steps.add({ files: [...files, ...sigs] });
  r.steps.check();
  r.steps["mac-check"]();
  r.steps.sign();
  assert.ok(!r.calls.some((c) => c.cmd === process.execPath));
  assert.throws(() => r.steps.add({ files: [sigs[0]] }), /not overwritten/);

  fs.writeFileSync(r.file(`${names.setup}.sig`), other.sign(`bytes of ${names.setup}`, comment(names.setup)));
  assert.throws(() => r.steps.check(), /another key/);
  assert.throws(() => r.steps.sign(), /another key/);
  assert.throws(() => r.steps.feed(), /another key/);
});

test("a key installed apps do not trust leaves no signature behind; a missing key is not replaced", () => {
  const r = setup({ signer: other });
  r.steps.add({ files: built() });
  r.steps["mac-check"]();
  assert.throws(() => r.steps.sign(), /another key/);
  assert.ok(!fs.existsSync(r.file(`${names.setup}.sig`)));
  fs.rmSync(r.settings.updaterKey);
  assert.throws(() => r.steps.sign(), /never make a new one/);
});

test("nothing is signed or uploaded that the Mac did not check", () => {
  const r = setup();
  r.steps.add({ files: built() });
  assert.throws(() => r.steps.sign(), /mac-check/);
  const done = ready();
  fs.appendFileSync(done.file(names.dmg), "x");
  assert.throws(() => done.steps.draft({ notes }), /mac-check/);
  assert.equal(done.github.releases.length, 0);
});

test("a draft that differs, an older version or another trusted key is not published", async () => {
  const changed = ready();
  changed.steps.draft({ notes });
  changed.github.releases[0].assets[0].digest = "sha256:0";
  await assert.rejects(changed.steps.publish({ yes: true }), /is not the file here/);
  const extra = ready();
  extra.steps.draft({ notes });
  extra.github.releases[0].assets.push({ name: "more" });
  await assert.rejects(extra.steps.publish({ yes: true }), /exactly the six files/);
  for (const [options, why] of [
    [{ latest: "v0.1.10" }, /not newer/],
    [{ latestKey: other.pubkey }, /another updater key/],
  ]) {
    const r = ready(options);
    r.steps.draft({ notes });
    await assert.rejects(r.steps.publish({ yes: true }), why);
    assert.equal(r.github.releases[0].draft, true);
  }
});

test("verify takes GitHub's numbered addresses and refuses what does not fit", async () => {
  const r = ready();
  const numbered = (name) => `https://api.github.com/repos/${REPO}/releases/assets/${name === names.setup ? 11 : 12}`;
  const { feed, feedUrl } = online(r, numbered);
  fs.rmSync(r.file(names.feed)); // the feed was written by GitHub's build
  await r.steps.verify();
  assert.match(r.logs.at(-1), /^VERIFIED/);

  r.web.set(numbered(names.archive), "something else");
  await assert.rejects(r.steps.verify(), /is not Quattro_0\.1\.7_aarch64/);
  feed.platforms["darwin-aarch64"].url = "https://example.invalid/x";
  assert.throws(() => feedFiles(feed, { version: V, repo: REPO }), /strange address/);
  delete feed.platforms["darwin-aarch64"];
  assert.throws(() => feedFiles(feed, { version: V, repo: REPO }), /strange address|nothing for darwin/);
  r.web.set(feedUrl, JSON.stringify({ ...feed, version: "0.1.6" }));
  await assert.rejects(r.steps.verify(), /still offered 0\.1\.6/);
});

test("the Mac: a marked folder, quoted settings, and the usual host key on another address", () => {
  const r = ready({ macHost: "192.0.2.7" });
  const ssh = r.calls.filter((c) => c.cmd === "ssh" && c.args[0] !== "-G");
  assert.ok(ssh.length);
  for (const c of [...ssh, ...r.calls.filter((c) => c.cmd === "scp")]) {
    assert.ok(c.args.includes("HostName=192.0.2.7"));
    assert.ok(c.args.includes("HostKeyAlias=usual.example"));
    assert.ok(c.args.includes("StrictHostKeyChecking=yes"));
  }
  const { id } = JSON.parse(fs.readFileSync(path.join(r.folder, "owner.json"), "utf8"));
  assert.ok(ssh[0].args.at(-1).includes(id));

  // the commands themselves, in a home of their own
  const sh = (command, home) => spawnSync("bash", ["-c", `cd "$1" && ${command}`, "_", home], { encoding: "utf8" });
  const home = path.join(tmp, "mac-home");
  const theirs = path.join(home, `quattro-release-${V}`);
  fs.mkdirSync(theirs, { recursive: true });
  const slashes = home.replaceAll("\\", "/");
  const prepare = ssh[0].args.at(-1);
  assert.notEqual(sh(prepare, slashes).status, 0, "somebody else's folder");
  fs.rmdirSync(theirs);
  assert.equal(sh(prepare, slashes).status, 0);
  assert.equal(sh(prepare, slashes).status, 0, "its own folder again");
  r.steps.clean({ unpublished: true });
  const remove = r.calls.findLast((c) => c.cmd === "ssh").args.at(-1);
  fs.writeFileSync(path.join(theirs, ".owner"), "another");
  assert.notEqual(sh(remove, slashes).status, 0);
  assert.ok(fs.existsSync(theirs));
  fs.writeFileSync(path.join(theirs, ".owner"), id);
  assert.equal(sh(remove, slashes).status, 0);
  assert.ok(!fs.existsSync(theirs));
});

test("clean removes its own folders only, and only when the version is public", () => {
  const r = ready();
  assert.throws(() => r.steps.clean({}), /not public/);
  r.steps.draft({ notes });
  assert.throws(() => r.steps.clean({}), /not public/);
  r.github.releases[0].draft = false;

  const source = path.join(r.folder, "source");
  git("worktree", "add", "-q", "--detach", source, `v${V}`);
  fs.mkdirSync(path.join(source, "target"));
  fs.writeFileSync(path.join(source, "mine.txt"), "work");
  assert.throws(() => r.steps.clean({}), /somebody changed files/);
  assert.ok(fs.existsSync(path.join(source, "mine.txt")));
  fs.rmSync(path.join(source, "mine.txt"));
  r.steps.clean({});
  assert.ok(!fs.existsSync(r.folder));
  assert.ok(!git("worktree", "list").includes("source"));

  const foreign = setup();
  fs.mkdirSync(foreign.folder, { recursive: true });
  assert.throws(() => foreign.steps.clean({ unpublished: true }), /not made by these steps/);
  assert.throws(() => foreign.steps.add({ files: built() }), /not made by these steps/);
  assert.ok(fs.existsSync(foreign.folder));
});

test("a tag GitHub has differently is not built or uploaded", () => {
  const r = ready();
  const bare = path.join(tmp, "origin.git");
  const there = git("rev-parse", `v${V}`);
  const blob = git("rev-parse", `v${V}^{tree}`);
  const moved = git("commit-tree", blob, "-m", "other");
  git("push", "-q", "origin", `${moved}:refs/heads/x`);
  execFileSync("git", ["update-ref", `refs/tags/v${V}`, moved], { cwd: bare });
  try {
    assert.throws(() => r.steps.draft({ notes }), /is not the tag here/);
    assert.throws(() => r.steps.mac(), /is not the tag here/);
  } finally {
    execFileSync("git", ["update-ref", `refs/tags/v${V}`, there], { cwd: bare });
  }
});

test("the builds use the release config, and the tag's bundle settings stay as these steps expect", () => {
  const read = (file) => fs.readFileSync(new URL(file, import.meta.url), "utf8");
  for (const file of ["./steps.mjs", "./mac.sh"]) assert.match(read(file), /src-tauri\/tauri\.release\.conf\.json/);
  const config = JSON.parse(read("../../apps/gui/src-tauri/tauri.release.conf.json"));
  assert.deepEqual(config.bundle.targets, ["nsis", "app", "dmg"]);
  assert.equal(
    spawnSync("bash", ["-n", "scripts/release/mac.sh"], { cwd: path.join(import.meta.dirname, "../..") }).status,
    0,
  );
});
