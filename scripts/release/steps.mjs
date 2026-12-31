// The steps of local.mjs. Each looks at the files again instead of trusting the step before, so they can
// be repeated, left out or done elsewhere. Nothing is overwritten.
import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

import { LINE, refusal } from "../release-line.mjs";
import { signatureProblem } from "./signature.mjs";

export const STEPS = [
  "windows",
  "mac",
  "add",
  "mac-check",
  "sign",
  "check",
  "feed",
  "draft",
  "publish",
  "verify",
  "clean",
];

const WINDOWS = "x86_64-pc-windows-msvc";
const CONFIG = "apps/gui/src-tauri/tauri.conf.json";
const OWNER = "quattro local release";
// `tauri build` would ask for the updater key; signing is a step of its own
const UNSIGNED = { bundle: { createUpdaterArtifacts: false } };

export function fileNames(version) {
  const setup = `Quattro_${version}_x64-setup.exe`;
  const archive = `Quattro_${version}_aarch64.app.tar.gz`;
  return { setup, archive, dmg: `Quattro_${version}_aarch64.dmg`, feed: "latest.json" };
}

/** latest.json, as installed apps read it. */
export function feedFor({ version, repo, signatures, date }) {
  const { setup, archive } = fileNames(version);
  const platform = (name) => ({
    signature: signatures[name],
    url: `https://github.com/${repo}/releases/download/v${version}/${name}`,
  });
  return {
    version,
    notes: "",
    pub_date: date,
    platforms: {
      "windows-x86_64": platform(setup),
      "windows-x86_64-nsis": platform(setup),
      "darwin-aarch64": platform(archive),
      "darwin-aarch64-app": platform(archive),
    },
  };
}

/**
 * The files a public latest.json sends installed apps to: file name to the addresses it has there. GitHub's
 * own builds may write an address by the file's number, ours by its name; anything else is refused.
 */
export function feedFiles(feed, { version, repo }) {
  const { setup, archive } = fileNames(version);
  const all = feedFor({ version, repo, signatures: {}, date: "" }).platforms;
  const files = { [setup]: new Set(), [archive]: new Set() };
  for (const [platform, { url }] of Object.entries(feed.platforms ?? {})) {
    if (!all[platform]) throw new Error(`latest.json has an unknown platform: ${platform}`);
    const numbered = `https://api.github.com/repos/${repo}/releases/assets/`;
    if (url !== all[platform].url && !(url.startsWith(numbered) && /^\d+$/.test(url.slice(numbered.length))))
      throw new Error(`latest.json sends ${platform} to a strange address: ${url}`);
    files[platform.startsWith("windows") ? setup : archive].add(url);
  }
  for (const platform of ["windows-x86_64", "darwin-aarch64"])
    if (!feed.platforms?.[platform]) throw new Error(`latest.json has nothing for ${platform}`);
  return files;
}

export function newer(version, than) {
  const [a, b] = [version, than].map((v) => v.replace(/^v/, "").split(".").map(Number));
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && a[at] > b[at];
}

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const quoted = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

/** The environment without keys, without a Quattro member's own variables and other build folders. */
export function buildEnv(env) {
  const left = Object.entries(env).filter(([k]) => !/^(TAURI_SIGNING_|APPLE_|QUATTRO_|CARGO_TARGET_DIR$)/i.test(k));
  return { ...Object.fromEntries(left), CI: "true" };
}

export function release({ root, settings, version, macHost, run, log, env = process.env, wait = sleep }) {
  const no = refusal({ branch: LINE.branch, version });
  if (no) throw new Error(no);
  if (!settings.work || !path.isAbsolute(settings.work)) throw new Error("settings: `work` must be an absolute folder");
  const inside = path.relative(root, settings.work);
  if (!inside || !(inside.startsWith("..") || path.isAbsolute(inside)))
    throw new Error("settings: `work` must be outside the repository");

  const tag = `v${version}`;
  const names = fileNames(version);
  const signed = [names.setup, names.archive];
  // GitHub's build signs the Mac archive before it gives it the version's name
  const signedAs = { [names.setup]: [names.setup], [names.archive]: [names.archive, "Quattro.app.tar.gz"] };
  const uploads = [names.setup, `${names.setup}.sig`, names.archive, `${names.archive}.sig`, names.dmg, names.feed];
  const folder = path.join(settings.work, version);
  const source = path.join(folder, "source");
  const at = (name) => path.join(folder, "files", name);
  const ownerFile = path.join(folder, "owner.json");
  const checkedFile = path.join(folder, "mac-check.json");
  const git = (...args) => run("git", args).trim();
  const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
  const writeJson = (file, data, flag = "w") => writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { flag });

  /** What the tag holds: its commit, and from the app's own settings the key it trusts and where it updates. */
  function tagged() {
    const commit = git("rev-parse", "--verify", `refs/tags/${tag}^{commit}`);
    const app = JSON.parse(git("show", `${commit}:${CONFIG}`));
    if (app.version !== version) throw new Error(`${tag} holds app version ${app.version}`);
    const { pubkey, endpoints } = app.plugins.updater;
    const repo = endpoints[0].match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\/latest\/download\//)?.[1];
    if (!repo) throw new Error("the app does not update from GitHub's latest release");
    return { commit, pubkey, repo, endpoint: endpoints[0] };
  }

  /** The same, and GitHub has this very tag, on the line that is released. */
  function pushed() {
    const t = tagged();
    const remote = git("ls-remote", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`).split("\n").filter(Boolean);
    // (an annotated tag has a second line, `^{}`, with the commit)
    if (remote.at(-1)?.split("\t")[0] !== t.commit) throw new Error(`${tag} on GitHub is not the tag here`);
    git("fetch", "-q", "origin", LINE.branch);
    try {
      git("merge-base", "--is-ancestor", t.commit, `refs/remotes/origin/${LINE.branch}`);
    } catch {
      throw new Error(`${tag} is not on ${LINE.branch}`);
    }
    return t;
  }

  /** This version's folder, when these steps made it for the commit the tag still names. */
  function owned() {
    if (!existsSync(folder)) throw new Error(`nothing was built or added for ${version} yet`);
    if (lstatSync(folder).isSymbolicLink()) throw new Error("the version's folder is a link; not touched");
    const owner = existsSync(ownerFile) ? readJson(ownerFile) : {};
    if (owner.tool !== OWNER || owner.version !== version || !/^[\w-]{36}$/.test(owner.id))
      throw new Error("the version's folder was not made by these steps; not touched");
    return owner;
  }

  function ownFolder(commit) {
    if (!existsSync(folder)) {
      mkdirSync(settings.work, { recursive: true });
      mkdirSync(folder);
      writeJson(ownerFile, { tool: OWNER, version, id: randomUUID(), commit }, "wx");
    }
    const owner = owned();
    if (owner.commit !== commit) throw new Error(`the folder of ${version} was made from another commit`);
    mkdirSync(path.join(folder, "files"), { recursive: true });
    return owner;
  }

  function missing(wanted) {
    owned();
    const gone = wanted.filter((name) => !existsSync(at(name)));
    if (gone.length) throw new Error(`not there yet: ${gone.join(", ")}`);
  }

  function refuseExisting(wanted) {
    const there = wanted.filter((name) => existsSync(at(name)));
    if (there.length) throw new Error(`already there, not overwritten: ${there.join(", ")}`);
  }

  function checkSignature(name, pubkey, file = at(name), signature = readFileSync(at(`${name}.sig`), "utf8")) {
    const problem = signatureProblem({ bytes: readFileSync(file), signature, pubkey, names: signedAs[name], version });
    if (problem) throw new Error(`the signature of ${name} is refused: ${problem}`);
  }

  function checkSignatures(pubkey) {
    missing(signed.flatMap((name) => [name, `${name}.sig`]));
    for (const name of signed) checkSignature(name, pubkey);
  }

  const macHashes = () => ({ archive: sha256(at(names.archive)), dmg: sha256(at(names.dmg)) });

  function checkNotarized() {
    missing([names.archive, names.dmg]);
    if (!existsSync(checkedFile) || !isDeepStrictEqual(readJson(checkedFile), macHashes()))
      throw new Error("the Mac has not checked these files: run `mac-check`");
  }

  function checkFeed(feed, repo) {
    const signatures = Object.fromEntries(signed.map((n) => [n, readFileSync(at(`${n}.sig`), "utf8").trim()]));
    if (!isDeepStrictEqual(feed, feedFor({ version, repo, signatures, date: feed.pub_date })))
      throw new Error("latest.json does not fit the files");
    if (Number.isNaN(Date.parse(feed.pub_date))) throw new Error("latest.json has no date");
  }

  /** Everything that is uploaded is there and fits together. */
  function checkAll({ pubkey, repo }) {
    missing(uploads);
    checkSignatures(pubkey);
    checkNotarized();
    checkFeed(readJson(at(names.feed)), repo);
  }

  const mac = {
    folder: `quattro-release-${version}`,
    options() {
      const { host, sshOptions = [] } = settings.mac ?? {};
      if (!host || host.startsWith("-")) throw new Error("settings: `mac.host` is missing");
      let direct = [];
      if (macHost) {
        if (!/^[\w][\w.:-]*$/.test(macHost)) throw new Error("--mac-host takes an address or a name");
        // another way to the same computer: it must show the key known for its usual address
        const usual = run("ssh", ["-G", ...sshOptions, host]);
        const known = (key) => usual.match(new RegExp(`^${key} (\\S+)`, "m"))?.[1];
        const alias = known("hostkeyalias") ?? known("hostname") ?? host;
        const strict = ["-o", `HostKeyAlias=${alias}`, "-o", "StrictHostKeyChecking=yes"];
        direct = ["-o", `HostName=${macHost}`, ...strict];
      }
      const steady = ["-o", "BatchMode=yes", "-o", "ServerAliveInterval=30"];
      return { host, options: [...direct, ...steady, ...sshOptions] };
    },
    ssh(command) {
      const { host, options } = this.options();
      run("ssh", [...options, host, command], { show: true });
    },
    /** `from` and `to` are relative to the version's folder: scp takes `C:` for a computer's name. */
    send(from, to) {
      const { host, options } = this.options();
      run("scp", ["-q", ...options, ...from, `${host}:${this.folder}/${to}`], { cwd: folder });
    },
    fetch(name) {
      const { host, options } = this.options();
      run("scp", ["-q", ...options, `${host}:${this.folder}/files/${name}`, "incoming/"], { cwd: folder });
    },
    mine: (id) => `[ ! -L "$d" ] && [ "$(cat "$d/.owner" 2>/dev/null)" = ${id} ]`,
    /** Its folder there, with this version's mark; a folder of somebody else is left alone. */
    prepare(owner) {
      if (!owner.mac) writeJson(ownerFile, { ...owner, mac: true });
      this.ssh(
        `d=${this.folder}; if [ -e "$d" ] || [ -L "$d" ]; then ${this.mine(owner.id)} || ` +
          `{ echo "$d on the Mac is not from these steps; not touched" >&2; exit 1; }; ` +
          `else mkdir "$d" && printf %s ${owner.id} > "$d/.owner"; fi && mkdir -p "$d/src" "$d/files"`,
      );
      copyFileSync(path.join(import.meta.dirname, "mac.sh"), path.join(folder, "mac.sh"));
      this.send(["mac.sh"], "");
    },
    remove(id) {
      this.ssh(
        `d=${this.folder}; if [ -e "$d" ] || [ -L "$d" ]; then ${this.mine(id)} && rm -rf "$d" || ` +
          `{ echo "$d on the Mac was not removed" >&2; exit 1; }; fi`,
      );
    },
  };

  const releases = (repo) =>
    run("gh", [
      "api",
      "--paginate",
      `repos/${repo}/releases?per_page=100`,
      "--jq",
      ".[] | {id, tag_name, draft} | @json",
    ])
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((r) => r.tag_name === tag);

  /** The draft of this version, holding exactly the files here. */
  function sameDraft(repo) {
    const found = releases(repo);
    if (found.length !== 1) throw new Error(`GitHub has ${found.length} releases for ${tag}, not one draft`);
    if (!found[0].draft) throw new Error(`${tag} is public already: run \`verify\``);
    const { assets } = JSON.parse(run("gh", ["api", `repos/${repo}/releases/${found[0].id}`]));
    if (!isDeepStrictEqual(assets.map((a) => a.name).sort(), [...uploads].sort()))
      throw new Error("the draft does not hold exactly the six files");
    for (const a of assets)
      if (a.state !== "uploaded" || a.digest !== `sha256:${sha256(at(a.name))}`)
        throw new Error(`the draft's ${a.name} is not the file here`);
    return found[0].id;
  }

  /** Downloads with the proxy of the environment and without: one of the two may be down. */
  function download(url, file) {
    // (the header gives the file instead of its description where the address has the file's number)
    const asFile = ["-H", "Accept: application/octet-stream"];
    const args = ["-fsSL", "--connect-timeout", "20", "--retry", "2", ...asFile, "-o", file, url];
    try {
      run("curl", args);
    } catch {
      run("curl", ["--noproxy", "*", ...args]);
    }
  }

  const steps = {
    windows() {
      if (process.platform !== "win32") throw new Error("the Windows installer is built on Windows");
      const { commit } = pushed();
      ownFolder(commit);
      refuseExisting([names.setup]);
      if (!existsSync(source)) git("worktree", "add", "--detach", source, commit);
      const state = (...args) => run("git", args, { cwd: source }).trim();
      if (state("rev-parse", "HEAD") !== commit || state("status", "--porcelain"))
        throw new Error("the build's worktree is not the tag as it was committed");
      const gui = path.join(source, "apps", "gui");
      const config = path.join(folder, "unsigned-updater.json");
      writeJson(config, UNSIGNED);
      const how = { cwd: gui, env: buildEnv(env), show: true };
      // (pnpm is a .cmd file, which only a shell starts)
      run("pnpm install --frozen-lockfile", [], { ...how, shell: true });
      const cli = path.join("node_modules", "@tauri-apps", "cli", "tauri.js");
      const configs = ["--config", "src-tauri/tauri.release.conf.json", "--config", config];
      run(process.execPath, [cli, "build", "--target", WINDOWS, ...configs], how);
      const built = path.join(source, "target", WINDOWS, "release");
      copyFileSync(path.join(built, "bundle", "nsis", names.setup), at(names.setup), constants.COPYFILE_EXCL);
      log(`installer: ${at(names.setup)}\ndaemon:    ${path.join(built, "quattro.exe")}`);
    },

    mac() {
      const { commit } = pushed();
      const macEnv = settings.mac?.env;
      if (!macEnv) throw new Error("settings: `mac.env` is missing");
      const owner = ownFolder(commit);
      refuseExisting([names.archive, names.dmg]);
      mac.prepare(owner);
      // what no build reads stays here
      const left = ["design/review", "docs", "ux"].map((p) => `:(exclude)${p}`);
      const packed = path.join(folder, "source.tar.gz");
      git("archive", "--format=tar.gz", "-o", packed, commit, "--", ".", ...left);
      writeJson(path.join(folder, "unsigned-updater.json"), UNSIGNED);
      mac.send(["source.tar.gz", "unsigned-updater.json"], "");
      mac.ssh(`cd ${mac.folder} && tar -xzf source.tar.gz -C src && bash mac.sh build ${version} ${quoted(macEnv)}`);
      const incoming = path.join(folder, "incoming");
      mkdirSync(incoming, { recursive: true });
      for (const name of [names.archive, names.dmg]) {
        mac.fetch(name);
        copyFileSync(path.join(incoming, name), at(name), constants.COPYFILE_EXCL);
      }
      rmSync(incoming, { recursive: true });
      steps["mac-check"]();
    },

    add({ files }) {
      ownFolder(tagged().commit);
      const known = uploads.filter((name) => name !== names.feed);
      const wrong = files.map((f) => path.basename(f)).filter((name) => !known.includes(name));
      if (wrong.length) throw new Error(`not a file of ${version}: ${wrong.join(", ")}`);
      refuseExisting(files.map((f) => path.basename(f)));
      for (const file of files) copyFileSync(file, at(path.basename(file)), constants.COPYFILE_EXCL);
      log(`added: ${files.map((f) => path.basename(f)).join(", ")}`);
    },

    "mac-check"() {
      const owner = ownFolder(tagged().commit);
      missing([names.archive, names.dmg]);
      const team = settings.mac?.team ?? "";
      if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error("settings: `mac.team` must be the ten characters of the team");
      mac.prepare(owner);
      const hashes = macHashes();
      mac.send([`files/${names.archive}`, `files/${names.dmg}`], "files/");
      mac.ssh(`bash ${mac.folder}/mac.sh check ${version} ${team} ${hashes.archive} ${hashes.dmg}`);
      writeJson(checkedFile, hashes);
      log("the Mac accepts the app in the archive and in the dmg");
    },

    sign() {
      const { pubkey } = tagged();
      missing(signed);
      checkNotarized();
      const open = signed.filter((name) => !existsSync(at(`${name}.sig`)));
      for (const name of signed) if (!open.includes(name)) checkSignature(name, pubkey);
      if (open.length) {
        const { updaterKey, updaterKeyPasswordFile: secret } = settings;
        if (!updaterKey || !existsSync(updaterKey))
          throw new Error("the updater key is not where the settings say; never make a new one, get the old one back");
        const cli = [source, root]
          .map((dir) => path.join(dir, "apps/gui/node_modules/@tauri-apps/cli/tauri.js"))
          .find((file) => existsSync(file));
        if (!cli) throw new Error("run `pnpm install` in apps/gui first: the signing tool is Tauri's");
        const password = secret
          ? readFileSync(secret, "utf8").replace(/\r?\n$/, "")
          : (env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "");
        // in the environment, not in the arguments, which every program on the computer can read
        const signer = {
          ...buildEnv(env),
          TAURI_SIGNING_PRIVATE_KEY_PATH: updaterKey,
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password,
        };
        for (const name of open) {
          run(process.execPath, [cli, "signer", "sign", "--app-version", version, at(name)], { env: signer });
          try {
            checkSignature(name, pubkey);
          } catch (e) {
            rmSync(at(`${name}.sig`), { force: true }); // made just now, of no use
            throw e;
          }
        }
      }
      log(`signed: ${open.join(", ") || "nothing new, both signatures were there"}`);
    },

    check() {
      checkSignatures(tagged().pubkey);
      log("installed apps accept both signatures");
    },

    feed() {
      const { pubkey, repo } = tagged();
      checkSignatures(pubkey);
      if (existsSync(at(names.feed))) {
        checkFeed(readJson(at(names.feed)), repo);
        log("latest.json was there and fits");
        return;
      }
      const signatures = Object.fromEntries(signed.map((n) => [n, readFileSync(at(`${n}.sig`), "utf8").trim()]));
      writeJson(at(names.feed), feedFor({ version, repo, signatures, date: new Date().toISOString() }), "wx");
      log(`feed: ${at(names.feed)}`);
    },

    draft({ notes }) {
      if (!notes || !readFileSync(notes, "utf8").trim()) throw new Error("draft needs --notes FILE, with text in it");
      const t = pushed();
      checkAll(t);
      if (releases(t.repo).length) throw new Error(`GitHub has a release for ${tag} already; not touched`);
      const about = ["--draft", "--verify-tag", "--title", `Quattro ${tag}`, "--notes-file", path.resolve(notes)];
      run("gh", ["release", "create", tag, "-R", t.repo, ...about, ...uploads.map(at)], { show: true });
      sameDraft(t.repo);
      log(`the draft of ${tag} holds the six files; nothing is public yet`);
    },

    async publish({ yes }) {
      const t = pushed();
      checkAll(t);
      const id = sameDraft(t.repo);
      const latest = JSON.parse(run("gh", ["api", `repos/${t.repo}/releases/latest`])).tag_name;
      if (!newer(version, latest)) throw new Error(`${latest} is public, ${tag} is not newer`);
      const raw = ["-H", "Accept: application/vnd.github.raw+json"];
      const before = JSON.parse(run("gh", ["api", ...raw, `repos/${t.repo}/contents/${CONFIG}?ref=${latest}`]));
      if (before.plugins.updater.pubkey !== t.pubkey)
        throw new Error(`${latest} trusts another updater key: installed apps would refuse ${tag}`);
      if (!yes) {
        log(`ready: ${tag} would replace ${latest} for every user. Nothing was changed; add --yes to publish.`);
        return;
      }
      run("gh", [
        "api",
        "-X",
        "PATCH",
        `repos/${t.repo}/releases/${id}`,
        "-F",
        "draft=false",
        "-f",
        "make_latest=true",
      ]);
      log(`${tag} is public`);
      await steps.verify();
    },

    async verify() {
      const { pubkey, repo, endpoint } = tagged();
      const dir = mkdtempSync(path.join(os.tmpdir(), "quattro-release-verify-"));
      const got = (name) => path.join(dir, name);
      try {
        let feed;
        for (let tries = 1; ; tries++) {
          download(endpoint, got(names.feed));
          feed = readJson(got(names.feed));
          if (feed.version === version) break;
          // GitHub needs a moment after publishing
          if (tries === 6 || newer(feed.version, version))
            throw new Error(`installed apps are still offered ${feed.version}`);
          await wait(10_000);
        }
        for (const name of uploads.filter((n) => n !== names.feed))
          download(`https://github.com/${repo}/releases/download/${tag}/${name}`, got(name));
        const signatures = Object.fromEntries(signed.map((n) => [n, readFileSync(got(`${n}.sig`), "utf8").trim()]));
        for (const name of signed) checkSignature(name, pubkey, got(name), signatures[name]);
        const files = feedFiles(feed, { version, repo });
        for (const [platform, { signature }] of Object.entries(feed.platforms))
          if (signature.trim() !== signatures[platform.startsWith("windows") ? names.setup : names.archive])
            throw new Error(`latest.json has another signature for ${platform} than the release`);
        // the very addresses installed apps are sent to
        for (const [name, urls] of Object.entries(files))
          for (const url of urls) {
            download(url, got("update"));
            if (sha256(got("update")) !== sha256(got(name))) throw new Error(`${url} is not ${name}`);
          }
        const here = uploads.filter((name) => existsSync(at(name)));
        for (const name of here)
          if (sha256(got(name)) !== sha256(at(name))) throw new Error(`the public ${name} is not the file here`);
        log(`VERIFIED ${tag}: feed, both signatures, six downloads (${here.length} compared with the files here)`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },

    clean({ unpublished }) {
      const owner = owned();
      if (!unpublished && releases(tagged().repo).every((r) => r.draft))
        throw new Error(`${tag} is not public: its files may still be needed (--unpublished removes them anyway)`);
      if (existsSync(source)) {
        // only the very worktree of this build, and only as it was checked out
        if (lstatSync(source).isSymbolicLink()) throw new Error("the build's worktree is a link; not touched");
        const top = run("git", ["rev-parse", "--show-toplevel"], { cwd: source }).trim();
        if (realpathSync.native(top) !== realpathSync.native(source))
          throw new Error("the build's folder is not a worktree; not touched");
        if (run("git", ["status", "--porcelain"], { cwd: source }).trim())
          throw new Error("somebody changed files in the build's worktree; not touched");
      }
      if (owner.mac) mac.remove(owner.id);
      if (existsSync(source)) {
        // first what the build made: Node removes the links pnpm sets, and does not follow them
        for (const made of ["apps/gui/node_modules", "target"])
          rmSync(path.join(source, made), { recursive: true, force: true, maxRetries: 5 });
        git("worktree", "remove", source);
      }
      rmSync(folder, { recursive: true, maxRetries: 5 });
      log(`CLEANED ${version}`);
    },
  };
  return steps;
}
