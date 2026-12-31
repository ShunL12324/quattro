// The release steps against a small repository and made-up keys: GitHub, the Mac and downloads are
// played by this file, so nothing leaves the computer.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, sign as ed25519 } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { productVersion } from "./setup-version.mjs";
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

/** The least of a Windows program that has a version inside. */
function installer(version = V, more = "") {
  const b = Buffer.alloc(0x300);
  b.write("MZ");
  b.writeUInt32LE(0x40, 0x3c);
  b.write("PE", 0x40);
  b.writeUInt16LE(1, 0x46); // one section
  b.writeUInt16LE(0xe0, 0x54);
  b.writeUInt16LE(0x10b, 0x58);
  b.writeUInt32LE(0x1000, 0x58 + 96 + 16);
  const section = 0x58 + 0xe0;
  [0x100, 0x1000, 0x100, 0x200].forEach((n, i) => b.writeUInt32LE(n, section + 8 + i * 4));
  // type 16, one name, one language, then where the information is
  [16, 1, 1033].forEach((id, level) => {
    const folder = 0x200 + level * 24;
    b.writeUInt16LE(1, folder + 14);
    b.writeUInt32LE(id, folder + 16);
    b.writeUInt32LE(level < 2 ? 0x80000000 + (level + 1) * 24 : 72, folder + 20);
  });
  b.writeUInt32LE(0x1060, 0x248);
  b.writeUInt32LE(0x60, 0x24c);
  b.writeUInt32LE(0xfeef04bd, 0x268);
  const [major, minor, patch] = version.split(".").map(Number);
  b.writeUInt16LE(minor, 0x268 + 16);
  b.writeUInt16LE(major, 0x268 + 18);
  b.writeUInt16LE(patch, 0x268 + 22);
  return Buffer.concat([b, Buffer.from(more)]);
}
const bytesOf = (name) => (name === names.setup ? installer() : Buffer.from(`bytes of ${name}`));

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
// what is published to, and the maintainer's own `origin`
const published = path.join(tmp, "published.git");
const origin = path.join(tmp, "origin.git");
for (const bare of [published, origin]) execFileSync("git", ["init", "-q", "--bare", bare]);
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
git("remote", "add", "origin", origin);
for (const bare of [published, origin]) git("push", "-q", bare, "stable", `v${V}`);
const inPublished = (...args) => execFileSync("git", args, { cwd: published, encoding: "utf8" }).trim();

/** What GitHub's API says about the tags, branches and commits of the repository. */
function gitApi(url) {
  const [, kind, ref] = url.match(/^repos\/someone\/thing\/(git\/ref|git\/tags|compare)\/([^?]+)/) ?? [];
  if (kind === "git/ref") {
    const sha = inPublished("rev-parse", `refs/${ref}`);
    return JSON.stringify({ object: { sha, type: inPublished("cat-file", "-t", sha) } });
  }
  if (kind === "git/tags")
    return JSON.stringify({ object: { sha: inPublished("rev-parse", `${ref}^{}`), type: "commit" } });
  if (kind !== "compare") return null;
  const [base, head] = ref.split("...");
  if (base === head) return "identical\n";
  return spawnSync("git", ["merge-base", "--is-ancestor", base, head], { cwd: published }).status ? "diverged\n" : "ahead\n";
}

let count = 0;
/** A release in a folder of its own. `web`: what an address gives; `calls`: every program that was asked. */
function setup({ latest = "v0.1.6", latestKey = trusted.pubkey, signer = trusted, version = V, macHost, scp = () => {}, build, afterGit = () => {} } = {}) {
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
    if (cmd === "git") {
      const said = execFileSync("git", args, { cwd: opts.cwd ?? root, encoding: "utf8" });
      afterGit(args);
      return said;
    }
    if (cmd === "ssh") return args[0] === "-G" ? "user me\nhostname usual.example\n" : "";
    if (cmd === "scp") return scp(args, opts) ?? "";
    if (cmd === "curl") {
      const url = args.at(-1);
      if (!web.has(url)) throw new Error(`404 ${url}`);
      fs.writeFileSync(args[args.indexOf("-o") + 1], web.get(url));
      return "";
    }
    if (cmd.startsWith("pnpm ")) return "";
    if (cmd === process.execPath && args.includes("build")) {
      build(opts);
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
    const said = gitApi(url);
    if (said !== null) return said;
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
    fs.writeFileSync(path.join(dir, name), bytesOf(name));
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
    fs.writeFileSync(path.join(dir, `${name}.sig`), trusted.sign(bytesOf(name), comment(called)));
    return path.join(dir, `${name}.sig`);
  });
  fs.rmSync(r.settings.updaterKey);
  r.steps.add({ files: [...files, ...sigs] });
  r.steps.check();
  r.steps["mac-check"]();
  r.steps.sign();
  assert.ok(!r.calls.some((c) => c.cmd === process.execPath));
  assert.throws(() => r.steps.add({ files: [sigs[0]] }), /not overwritten/);

  fs.writeFileSync(r.file(`${names.setup}.sig`), other.sign(bytesOf(names.setup), comment(names.setup)));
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

/** Another commit with the same app, reachable only from the branch `x` of a repository. */
function otherCommit(bare) {
  const made = git("commit-tree", git("rev-parse", `v${V}^{tree}`), "-m", `other ${++count}`);
  git("push", "-q", "-f", bare, `${made}:refs/heads/x`);
  return made;
}
const setTag = (bare, commit) => execFileSync("git", ["update-ref", `refs/tags/v${V}`, commit], { cwd: bare });

test("tag and line are those of the repository that is published to, whatever origin has", async () => {
  const there = git("rev-parse", `v${V}`);
  const r = ready();
  try {
    setTag(published, otherCommit(published)); // origin still has the tag that is here
    for (const step of ["mac", ...(process.platform === "win32" ? ["windows"] : [])])
      assert.throws(() => r.steps[step](), /v0\.1\.7 in someone\/thing is not the tag here/);
    assert.throws(() => r.steps.draft({ notes }), /is not the tag here/);
    assert.equal(r.github.releases.length, 0);
    setTag(published, there);
    r.steps.draft({ notes });
    setTag(published, otherCommit(published));
    await assert.rejects(r.steps.publish({ yes: true }), /is not the tag here/);
    assert.equal(r.github.releases[0].draft, true);

    // the same tag, but on no released line there, while origin's line has it
    const aside = otherCommit(published);
    setTag(published, aside);
    git("tag", "-f", `v${V}`, aside);
    git("push", "-q", "-f", origin, `${aside}:refs/heads/stable`, `v${V}`);
    assert.throws(() => setup().steps.mac(), /not on stable of someone\/thing/);
  } finally {
    setTag(published, there);
    git("tag", "-f", `v${V}`, there);
    git("push", "-q", "-f", origin, `${there}:refs/heads/stable`, `v${V}`);
  }
});

test("an annotated tag counts as the commit it names", () => {
  const there = git("rev-parse", `v${V}`);
  git("tag", "-a", "-m", "x", "annotated", there);
  git("push", "-q", published, "annotated");
  try {
    setTag(published, git("rev-parse", "refs/tags/annotated"));
    ready().steps.draft({ notes });
  } finally {
    setTag(published, there);
  }
});

test("after the tag was set anew, files of the old commit are not signed or uploaded", async () => {
  const there = git("rev-parse", `v${V}`);
  const drafted = ready();
  drafted.steps.draft({ notes });
  const r = ready();
  const unsigned = setup();
  unsigned.steps.add({ files: built() });
  unsigned.steps["mac-check"]();
  try {
    // the new commit is on the line, with the same version and key
    git("commit", "-q", "--allow-empty", "-m", "again");
    git("tag", "-f", `v${V}`);
    git("push", "-q", "-f", published, "stable", `v${V}`);
    const old = /from another commit than v0\.1\.7/;
    assert.throws(() => unsigned.steps.sign(), old);
    for (const step of ["sign", "check", "feed", "mac", "mac-check"]) assert.throws(() => r.steps[step]({}), old, step);
    assert.throws(() => r.steps.draft({ notes }), old);
    assert.equal(r.github.releases.length, 0);
    await assert.rejects(drafted.steps.publish({ yes: true }), old);
    assert.equal(drafted.github.releases[0].draft, true);

    r.steps.clean({ unpublished: true });
    r.steps.add({ files: built() });
    r.steps["mac-check"]();
    r.steps.sign();
    r.steps.feed();
    r.steps.draft({ notes });
  } finally {
    git("reset", "-q", "--hard", there);
    git("tag", "-f", `v${V}`, there);
    git("push", "-q", "-f", published, "stable", `v${V}`);
  }
});

test("clean keeps work done in the build's worktree, and files it does not know", () => {
  const r = ready();
  const source = path.join(r.folder, "source");
  git("worktree", "add", "-q", "--detach", source, `v${V}`);
  const there = (...args) => execFileSync("git", args, { cwd: source, encoding: "utf8" }).trim();
  const refused = (why) => {
    const before = r.calls.length;
    assert.throws(() => r.steps.clean({ unpublished: true }), why);
    assert.ok(fs.existsSync(path.join(source, CONFIG)) && fs.existsSync(r.file(names.setup)));
    assert.ok(!r.calls.slice(before).some((c) => c.cmd === "ssh"), "nor on the Mac");
  };
  there("commit", "-q", "--allow-empty", "-m", "a repair");
  const repair = there("rev-parse", "HEAD");
  refused(/somebody worked there/);
  there("checkout", "-q", "--detach", `v${V}`);
  refused(/other commits too/);
  git("branch", "kept", repair);
  git("worktree", "remove", source);
  git("worktree", "add", "-q", "-b", "mine", source, `v${V}`);
  refused(/somebody worked there/);
  there("checkout", "-q", "--detach");
  git("worktree", "lock", source);
  refused(/locked/);
  git("worktree", "unlock", source);
  fs.writeFileSync(path.join(root, ".git/info/exclude"), "node_modules\n*.env\n");
  fs.writeFileSync(path.join(source, "my.env"), "x"); // ignored by Git
  refused(/my\.env/);
  fs.rmSync(path.join(source, "my.env"));
  for (const mine of [path.join(r.folder, "notes.md"), r.file("notes.md")]) {
    fs.writeFileSync(mine, "my notes");
    refused(/notes\.md/);
    assert.equal(fs.readFileSync(mine, "utf8"), "my notes");
    fs.rmSync(mine);
  }
  r.steps.clean({ unpublished: true });
  assert.ok(!fs.existsSync(r.folder));

  const plain = ready();
  fs.mkdirSync(path.join(plain.folder, "source"));
  assert.throws(() => plain.steps.clean({ unpublished: true }), /not a worktree/);
});

test("clean removes very long paths, and not what a link there leads to", () => {
  const r = ready();
  const source = path.join(r.folder, "source");
  git("worktree", "add", "-q", "--detach", source, `v${V}`);
  const long = path.join(source, "target", ...Array(8).fill("d".repeat(50)));
  fs.mkdirSync(path.toNamespacedPath(long), { recursive: true });
  fs.writeFileSync(path.toNamespacedPath(path.join(long, "file")), "x");
  const outside = path.join(tmp, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "keep"), "x");
  const modules = path.join(source, "apps/gui/node_modules");
  fs.mkdirSync(modules);
  fs.symlinkSync(outside, path.join(modules, "linked"), "junction");
  fs.writeFileSync(r.file(`${names.dmg}.${randomUUID()}.part`), "a copy that was stopped");
  r.steps.clean({ unpublished: true });
  assert.ok(!fs.existsSync(r.folder));
  assert.ok(!git("worktree", "list").includes("source"));
  assert.ok(fs.existsSync(path.join(outside, "keep")));
});

test("clean takes no folder for its own because of the name", () => {
  const r = ready();
  const source = path.join(r.folder, "source");
  const aside = path.join(r.folder, "source-removed");
  const refused = (why) => {
    assert.throws(() => r.steps.clean({ unpublished: true }), why);
    assert.equal(fs.readFileSync(path.join(aside, "mine.txt"), "utf8"), "work");
    assert.ok(fs.existsSync(r.file(names.setup)));
  };
  // somebody else's, beside the build's worktree
  git("worktree", "add", "-q", "--detach", source, `v${V}`);
  fs.mkdirSync(aside);
  fs.writeFileSync(path.join(aside, "mine.txt"), "work");
  refused(/not from these steps.*source-removed/);
  assert.ok(fs.existsSync(path.join(source, CONFIG)));
  fs.rmSync(aside, { recursive: true });
  // the worktree itself, moved away by hand with a repair in it
  fs.writeFileSync(path.join(source, "mine.txt"), "work");
  fs.renameSync(source, aside);
  refused(/not from these steps.*source-removed/);
  const uuid = `source-${randomUUID()}`; // nor by the form of the name alone
  fs.renameSync(aside, path.join(r.folder, uuid));
  assert.throws(() => r.steps.clean({ unpublished: true }), /not from these steps/);
  assert.ok(fs.existsSync(path.join(r.folder, uuid, "mine.txt")));
  fs.renameSync(path.join(r.folder, uuid), source);
  fs.rmSync(path.join(source, "mine.txt"));
  r.steps.clean({ unpublished: true });
  assert.ok(!fs.existsSync(r.folder));
});

test("a clean that was stopped looks again at the worktree it had moved", () => {
  let stop = () => false;
  const afterGit = (args) => {
    if (stop(args)) throw new Error("stopped");
  };
  const begin = () => {
    const r = ready({ afterGit });
    const source = path.join(r.folder, "source");
    git("worktree", "add", "-q", "--detach", source, `v${V}`);
    return { ...r, source, moved: () => fs.readdirSync(r.folder).filter((name) => name.startsWith("source-")) };
  };
  const clean = (r) => r.steps.clean({ unpublished: true });

  // stopped before Git let go of it (the lock makes Git refuse at that point)
  const r = begin();
  const admin = path.join(root, ".git/worktrees", path.basename(git("-C", r.source, "rev-parse", "--git-dir")));
  stop = (args) => args[0] === "status" && (fs.writeFileSync(path.join(admin, "locked"), ""), false);
  assert.throws(() => clean(r));
  stop = () => false;
  fs.rmSync(path.join(admin, "locked"));
  const [name] = r.moved();
  assert.ok(name && !fs.existsSync(r.source));
  assert.throws(() => r.steps.sign(), /clean. has begun/);
  fs.writeFileSync(path.join(r.folder, name, "repair.txt"), "work");
  assert.throws(() => clean(r), /somebody changed files.*repair\.txt/);
  assert.equal(fs.readFileSync(path.join(r.source, "repair.txt"), "utf8"), "work");
  fs.rmSync(path.join(r.source, "repair.txt"));
  clean(r);
  assert.ok(!fs.existsSync(r.folder));

  // Git had let go of it, but that was not written down: nobody can look at it any more, so it stays
  const late = begin();
  stop = (args) => args[1] === "remove";
  assert.throws(() => clean(late), /stopped/);
  stop = () => false;
  assert.throws(() => clean(late), /not a worktree/);
  assert.ok(fs.existsSync(path.join(late.source, CONFIG)));

  // stopped while deleting, after everything was checked: goes on
  const record = path.join(late.folder, "removing.json");
  const { folder } = JSON.parse(fs.readFileSync(record, "utf8"));
  fs.renameSync(late.source, path.join(late.folder, folder));
  fs.rmSync(path.join(late.folder, folder, CONFIG));
  fs.writeFileSync(record, JSON.stringify({ folder, checked: true }));
  clean(late);
  assert.ok(!fs.existsSync(late.folder));
});

test("mac can be repeated after a dropped transfer, and after it stopped between the two files", () => {
  let dropped = names.dmg;
  let builds = 0;
  const scp = (args, { cwd }) => {
    const name = path.posix.basename(args.at(-2));
    if (args.at(-1) !== "incoming/") return;
    if (name === dropped) throw new Error("connection lost");
    fs.writeFileSync(path.join(cwd, "incoming", name), `build ${builds} of ${name}`);
  };
  const r = setup({ scp });
  const asked = (what) => r.calls.filter((c) => c.cmd === "ssh" && c.args.at(-1).includes(what)).length;
  builds++;
  assert.throws(() => r.steps.mac(), /connection lost/);
  assert.ok(!fs.existsSync(r.file(names.archive)), "one alone is not taken");
  builds++;
  dropped = null;
  r.steps.mac();
  for (const name of [names.archive, names.dmg])
    assert.equal(fs.readFileSync(r.file(name), "utf8"), `build 2 of ${name}`);
  assert.equal(asked("mac.sh build"), 2);
  assert.throws(() => r.steps.mac(), /not overwritten/);

  // both came back, only the first got its place
  const incoming = path.join(r.folder, "incoming");
  const stopped = () => {
    fs.mkdirSync(incoming);
    const both = [names.archive, names.dmg];
    for (const name of both) fs.copyFileSync(r.file(name), path.join(incoming, name));
    const hashes = both.map((name) => [name, sha256(fs.readFileSync(r.file(name)))]);
    fs.writeFileSync(path.join(incoming, "fetched.json"), JSON.stringify(Object.fromEntries(hashes)));
    fs.rmSync(r.file(names.dmg));
  };
  stopped();
  r.steps.mac();
  assert.equal(asked("mac.sh build"), 2, "not built again");
  assert.equal(fs.readFileSync(r.file(names.dmg), "utf8"), `build 2 of ${names.dmg}`);
  assert.ok(!fs.existsSync(incoming));
  stopped();
  fs.writeFileSync(r.file(names.archive), "another");
  assert.throws(() => r.steps.mac(), /is not the file the Mac built/);
  assert.equal(fs.readFileSync(r.file(names.archive), "utf8"), "another");
});

test("an installer of another version is not taken, signed or uploaded under this name", async () => {
  assert.equal(productVersion(installer("0.1.7")), "0.1.7.0");
  for (const bytes of ["", "MZ", "no program", installer().subarray(0, 0x260)])
    assert.equal(productVersion(Buffer.from(bytes)), null);

  const files = built();
  fs.writeFileSync(files[0], installer("0.1.6"));
  const wrong = /not the installer of 0\.1\.7: inside it says 0\.1\.6\.0/;
  const r = setup();
  assert.throws(() => r.steps.add({ files }), wrong);
  assert.ok(!fs.existsSync(r.file(names.archive)), "none of them is taken");

  // even with a good signature that names this version
  const old = ready();
  fs.writeFileSync(old.file(names.setup), installer("0.1.6"));
  fs.rmSync(old.file(`${names.setup}.sig`));
  assert.throws(() => old.steps.sign(), wrong);
  assert.ok(!fs.existsSync(old.file(`${names.setup}.sig`)));
  fs.writeFileSync(old.file(`${names.setup}.sig`), trusted.sign(installer("0.1.6"), comment(names.setup)));
  for (const step of ["check", "feed"]) assert.throws(() => old.steps[step](), wrong);
  assert.throws(() => old.steps.draft({ notes }), wrong);
  online(old);
  await assert.rejects(old.steps.verify(), wrong);
});

test("the Windows build takes its place only as this version", { skip: process.platform !== "win32" }, () => {
  let version = "0.1.6";
  const build = ({ cwd }) => {
    const dir = path.join(cwd, "../../target/x86_64-pc-windows-msvc/release/bundle/nsis");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, names.setup), installer(version));
  };
  const r = setup({ build });
  assert.throws(() => r.steps.windows(), /inside it says 0\.1\.6/);
  assert.ok(!fs.existsSync(r.file(names.setup)));
  version = V;
  r.steps.windows();
  assert.deepEqual(fs.readFileSync(r.file(names.setup)), installer());
  assert.throws(() => r.steps.windows(), /not overwritten/);
  r.steps.clean({ unpublished: true });
  assert.ok(!fs.existsSync(r.folder));
});

/** `add` of each file in a process of its own, all let go at once; gives what each said when it failed. */
async function addTogether(work, files) {
  const child = path.join(tmp, "child.mjs");
  fs.writeFileSync(
    child,
    `const { steps, root, work, version, app, file } = JSON.parse(process.argv[2]);
    const { release } = await import(steps);
    const run = (_, [what]) => (what === "show" ? app : "c0");
    const r = release({ root, settings: { work }, version, run, log() {} });
    process.stdout.write("ready");
    process.stdin.once("data", () => {
      r.add({ files: [file] });
      process.exit(0);
    });`,
  );
  fs.mkdirSync(work);
  const steps = new URL("./steps.mjs", import.meta.url).href;
  const about = { steps, root, work, version: V, app: app(V, trusted.pubkey) };
  const all = files.map((file) => spawn(process.execPath, [child, JSON.stringify({ ...about, file })]));
  const ends = all.map(async (p) => {
    let said = "";
    p.stderr.on("data", (d) => (said += d));
    const [code] = await once(p, "close");
    return code === 0 ? "" : said || "failed";
  });
  await Promise.all(all.map((p) => once(p.stdout, "data")));
  for (const p of all) p.stdin.write("go");
  return Promise.all(ends);
}

test("steps started together share one folder", async () => {
  const files = built();
  for (const name of [names.setup, names.archive]) {
    files.push(path.join(path.dirname(files[0]), `${name}.sig`));
    fs.writeFileSync(files.at(-1), "x");
  }
  const all = files.map((f) => path.basename(f)).sort();
  for (let round = 0; round < 4; round++) {
    const work = path.join(tmp, `together${round}`);
    const said = await addTogether(work, files);
    assert.deepEqual(said, files.map(() => ""));
    assert.deepEqual(fs.readdirSync(work), [V], "and nothing half made is left");
    assert.deepEqual(fs.readdirSync(path.join(work, V, "files")).sort(), all);
  }
});

test("of two files with one name, added together, one is taken whole and stays", async () => {
  const files = [1, 2, 3, 4].map((n) => {
    const dir = path.join(tmp, `same${n}`);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, names.dmg), Buffer.alloc(24 * 1024 * 1024, n));
    return path.join(dir, names.dmg);
  });
  for (let round = 0; round < 4; round++) {
    const work = path.join(tmp, `same-work${round}`);
    const said = await addTogether(work, files);
    const taken = files.filter((_, i) => said[i] === "");
    assert.equal(taken.length, 1, said.join("\n"));
    for (const text of said.filter(Boolean)) assert.match(text, /already there, not overwritten/);
    const dir = path.join(work, V, "files");
    assert.deepEqual(fs.readdirSync(dir), [names.dmg]);
    assert.equal(sha256(fs.readFileSync(path.join(dir, names.dmg))), sha256(fs.readFileSync(taken[0])));
    fs.rmSync(work, { recursive: true });
  }
});

test("the Mac build waits for a valid ticket and records failures Tauri ignores", () => {
  const dir = path.join(tmp, "apple tools");
  fs.mkdirSync(dir);
  fs.copyFileSync(new URL("./mac-xcrun.sh", import.meta.url), path.join(dir, "xcrun"));
  fs.writeFileSync(path.join(dir, "sleep"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(
    path.join(dir, "apple"),
    `#!/bin/bash
if [ "$1" != stapler ]; then printf '<%s>\\n' "$@"; exit 19; fi
echo "$2" >> calls
case "$SCENARIO:$2" in
  unavailable:staple | invalid:validate) exit 1 ;;
  late:staple) [ "$(wc -l < calls)" -gt 1 ] ;;
esac
`,
    { mode: 0o755 },
  );
  const failed = path.join(dir, "staple-failed");
  const calls = path.join(dir, "calls");
  const run = (scenario, args) =>
    spawnSync("bash", ["-c", 'PATH="$PWD:$PATH" QUATTRO_APPLE_XCRUN=./apple bash ./xcrun "$@"', "_", ...args], {
      cwd: dir,
      env: { ...process.env, SCENARIO: scenario },
      encoding: "utf8",
    });
  const staple = ["stapler", "staple", "-v", "Quattro.app"];
  for (const [scenario, expected] of [
    ["ready", ["staple", "validate"]],
    ["late", ["staple", "staple", "validate"]],
  ]) {
    fs.writeFileSync(calls, "");
    assert.equal(run(scenario, staple).status, 0);
    assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split(/\r?\n/), expected);
    assert.ok(!fs.existsSync(failed));
  }
  for (const scenario of ["unavailable", "invalid"]) {
    assert.equal(run(scenario, staple).status, 1);
    assert.ok(fs.existsSync(failed));
    fs.unlinkSync(failed);
  }
  const other = run("ready", ["notarytool", "one argument with spaces"]);
  assert.equal(other.status, 19);
  assert.equal(other.stdout.trim(), "<notarytool>\n<one argument with spaces>");
  assert.ok(!fs.existsSync(failed));

  // Model Tauri returning success despite the failed stapler. mac.sh must stop before exporting either file.
  for (const name of ["mac.sh", "mac-xcrun.sh"]) fs.copyFileSync(new URL(name, import.meta.url), path.join(dir, name));
  fs.mkdirSync(path.join(dir, "src/apps/gui"), { recursive: true });
  fs.writeFileSync(path.join(dir, "uname"), "#!/bin/bash\necho Darwin\n", { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "apple.env"), `
export APPLE_SIGNING_IDENTITY=test APPLE_API_KEY=test APPLE_API_ISSUER=test APPLE_API_KEY_PATH=test
export PATH="$here:$PATH"
xcrun() { return 0; }
curl() { return 0; }
pnpm() { return 0; }
node() { SCENARIO=unavailable QUATTRO_APPLE_XCRUN="$here/apple" command xcrun stapler staple -v Quattro.app || :; }
`);
  const build = spawnSync("bash", ["-c", 'PATH="$PWD:$PATH" bash mac.sh build 0.1.7 ./apple.env'], { cwd: dir, encoding: "utf8" });
  assert.equal(build.status, 1);
  assert.match(build.stderr, /ticket could not be stapled and validated/);
  assert.ok(!fs.existsSync(path.join(dir, "files")));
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
