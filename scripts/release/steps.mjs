// The steps of local.mjs. Each looks at the files again instead of trusting the step before, so they can
// be repeated, left out or done elsewhere. Nothing is overwritten.
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

import { LINE, refusal } from "../release-line.mjs";
import { productVersion } from "./setup-version.mjs";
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
  const onMac = path.join(folder, "on-mac");
  const unsigned = path.join(folder, "unsigned-updater.json");
  const incoming = path.join(folder, "incoming");
  const fetchedFile = path.join(incoming, "fetched.json");
  const removingFile = path.join(folder, "removing.json");
  const macScripts = ["mac.sh", "mac-xcrun.sh"];
  const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
  /** All that these steps ever write, by folder; `clean` stops at anything else. */
  const ours = {
    incoming: [names.archive, names.dmg, path.basename(fetchedFile)],
    files: uploads,
    ".": [
      ...["files", ...macScripts, "source.tar.gz"],
      ...[checkedFile, onMac, unsigned, incoming, source, removingFile, ownerFile].map((p) => path.basename(p)),
    ],
  };
  const copying = new RegExp(`^(.+)\\.${UUID}\\.part$`); // a file on its way into `files`
  const isOurs = (dir, name) =>
    ours[dir].includes(name) || (dir === "files" && uploads.includes(name.match(copying)?.[1]));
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

  /** The commit a tag or branch has in the repository on GitHub. */
  function onGitHub(repo, ref) {
    const ask = (what) => JSON.parse(run("gh", ["api", `repos/${repo}/git/${what}`])).object;
    let object = ask(`ref/${ref}`);
    while (object.type === "tag") object = ask(`tags/${object.sha}`); // an annotated one
    return object.sha;
  }

  /**
   * The same, and the repository that is published to has this very tag, on the line that is released.
   * That repository is asked itself: `origin` may be a fork or a mirror with another tag of this name.
   */
  function pushed() {
    const t = tagged();
    if (onGitHub(t.repo, `tags/${tag}`) !== t.commit) throw new Error(`${tag} in ${t.repo} is not the tag here`);
    const line = onGitHub(t.repo, `heads/${LINE.branch}`);
    const compared = `repos/${t.repo}/compare/${t.commit}...${line}?per_page=1`;
    if (!["ahead", "identical"].includes(run("gh", ["api", compared, "--jq", ".status"]).trim()))
      throw new Error(`${tag} is not on ${LINE.branch} of ${t.repo}`);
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

  /** The same, and its files belong to the commit the tag names now: a tag may have been set anew. */
  function current(commit) {
    const owner = owned();
    if (existsSync(removingFile)) throw new Error(`\`clean\` has begun with ${version}: let it finish first`);
    if (owner.commit !== commit)
      throw new Error(`the files of ${version} here are from another commit than ${tag}: \`clean --unpublished\` first`);
    return owner;
  }

  /** Makes the folder if needed. `windows` and `mac` may start together: it appears complete or not at all. */
  function ownFolder(commit) {
    if (!existsSync(folder)) {
      mkdirSync(settings.work, { recursive: true });
      const fresh = mkdtempSync(path.join(settings.work, `.${version}-`));
      mkdirSync(path.join(fresh, "files"));
      writeJson(path.join(fresh, path.basename(ownerFile)), { tool: OWNER, version, id: randomUUID(), commit });
      writeJson(path.join(fresh, path.basename(unsigned)), UNSIGNED);
      try {
        renameSync(fresh, folder);
      } catch (e) {
        rmSync(fresh, { recursive: true });
        if (!existsSync(folder)) throw e; // else the other step was first
      }
    }
    return current(commit);
  }

  /** Gives a file its place here: whole or not at all, and never over another. */
  function place(from, name) {
    const part = at(`${name}.${randomUUID()}.part`); // no other writer has the same
    try {
      copyFileSync(from, part);
      linkSync(part, at(name));
    } catch (e) {
      throw e.code === "EEXIST" ? new Error(`already there, not overwritten: ${name}`) : e;
    } finally {
      rmSync(part, { force: true });
    }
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

  /** A file's name says nothing: the installer itself must be this version. (`mac-check` looks into the app.) */
  function checkSetup(file = at(names.setup)) {
    const found = productVersion(readFileSync(file));
    if (found !== `${version}.0`)
      throw new Error(`${path.basename(file)} is not the installer of ${version}: inside it says ${found ?? "nothing"}`);
  }

  function checkSignatures({ commit, pubkey }) {
    current(commit);
    missing(signed.flatMap((name) => [name, `${name}.sig`]));
    checkSetup();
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
  function checkAll(t) {
    checkSignatures(t);
    missing(uploads);
    checkNotarized();
    checkFeed(readJson(at(names.feed)), t.repo);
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
      writeFileSync(onMac, ""); // `clean` has something to remove there
      this.ssh(
        `d=${this.folder}; if [ -e "$d" ] || [ -L "$d" ]; then ${this.mine(owner.id)} || ` +
          `{ echo "$d on the Mac is not from these steps; not touched" >&2; exit 1; }; ` +
          `else mkdir "$d" && printf %s ${owner.id} > "$d/.owner"; fi && mkdir -p "$d/src" "$d/files"`,
      );
      for (const name of macScripts) copyFileSync(path.join(import.meta.dirname, name), path.join(folder, name));
      this.send(macScripts, "");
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

  /**
   * Whether Git knows the build's worktree. Refuses one that is not as the build made it: a commit made
   * there is held by nothing else, and ignored files would go without a word.
   */
  function buildWorktree(commit) {
    if (existsSync(source) && lstatSync(source).isSymbolicLink())
      throw new Error("the build's worktree is a link; not touched");
    const real = (p) => {
      const dir = path.dirname(p);
      return existsSync(dir) ? path.join(realpathSync.native(dir), path.basename(p)) : path.resolve(p);
    };
    const about = git("worktree", "list", "--porcelain")
      .split(/\n\n/)
      .map((block) => block.split("\n"))
      .find(([first]) => real(first.replace(/^worktree /, "")) === real(source));
    if (!about) {
      if (existsSync(source)) throw new Error("the build's folder is not a worktree; not touched");
      return false;
    }
    if (!about.includes(`HEAD ${commit}`) || !about.includes("detached"))
      throw new Error("the build's worktree is not at the commit that was built: somebody worked there; not touched");
    if (about.some((line) => /^locked\b/.test(line))) throw new Error("the build's worktree is locked; not touched");
    if (existsSync(source)) {
      const heads = run("git", ["log", "-g", "--format=%H", "HEAD"], { cwd: source }).split("\n").filter(Boolean);
      if (heads.some((head) => head !== commit))
        throw new Error("the build's worktree was at other commits too: somebody worked there; not touched");
      const made = /^!! (.*\/)?(node_modules|target|apps\/gui\/(dist|src-tauri\/(gen|binaries)(\/.*)?))\/$|\.tsbuildinfo$/;
      const changed = run("git", ["status", "--porcelain", "--ignored"], { cwd: source })
        .split("\n")
        .filter((line) => line && !made.test(line));
      if (changed.length) throw new Error(`somebody changed files in the build's worktree; not touched: ${changed}`);
    }
    return true;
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
      const how = { cwd: gui, env: buildEnv(env), show: true };
      // (pnpm is a .cmd file, which only a shell starts)
      run("pnpm install --frozen-lockfile", [], { ...how, shell: true });
      const cli = path.join("node_modules", "@tauri-apps", "cli", "tauri.js");
      const configs = ["--config", "src-tauri/tauri.release.conf.json", "--config", unsigned];
      run(process.execPath, [cli, "build", "--target", WINDOWS, ...configs], how);
      const built = path.join(source, "target", WINDOWS, "release");
      const installer = path.join(built, "bundle", "nsis", names.setup);
      checkSetup(installer);
      place(installer, names.setup);
      log(`installer: ${at(names.setup)}\ndaemon:    ${path.join(built, "quattro.exe")}`);
    },

    mac() {
      const { commit } = pushed();
      const macEnv = settings.mac?.env;
      if (!macEnv) throw new Error("settings: `mac.env` is missing");
      const owner = ownFolder(commit);
      const both = [names.archive, names.dmg];
      // once both files came back whole, a repeated `mac` goes on from there
      if (!existsSync(fetchedFile)) {
        refuseExisting(both);
        mac.prepare(owner);
        // what no build reads stays here
        const left = ["design/review", "docs", "ux"].map((p) => `:(exclude)${p}`);
        const packed = path.join(folder, "source.tar.gz");
        git("archive", "--format=tar.gz", "-o", packed, commit, "--", ".", ...left);
        mac.send(["source.tar.gz", path.basename(unsigned)], "");
        mac.ssh(`cd ${mac.folder} && tar -xzf source.tar.gz -C src && bash mac.sh build ${version} ${quoted(macEnv)}`);
        mkdirSync(incoming, { recursive: true });
        for (const name of both) mac.fetch(name);
        writeJson(fetchedFile, Object.fromEntries(both.map((name) => [name, sha256(path.join(incoming, name))])));
      }
      const fetched = readJson(fetchedFile);
      for (const name of both) {
        if (!existsSync(at(name))) place(path.join(incoming, name), name);
        if (sha256(at(name)) !== fetched[name]) throw new Error(`${name} here is not the file the Mac built`);
      }
      steps["mac-check"]();
      rmSync(incoming, { recursive: true });
    },

    add({ files }) {
      ownFolder(tagged().commit);
      const known = uploads.filter((name) => name !== names.feed);
      const wrong = files.map((f) => path.basename(f)).filter((name) => !known.includes(name));
      if (wrong.length) throw new Error(`not a file of ${version}: ${wrong.join(", ")}`);
      refuseExisting(files.map((f) => path.basename(f)));
      for (const file of files) if (path.basename(file) === names.setup) checkSetup(file);
      for (const file of files) place(file, path.basename(file));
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
      const { commit, pubkey } = tagged();
      current(commit);
      missing(signed);
      checkSetup();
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
      checkSignatures(tagged());
      log("installed apps accept both signatures");
    },

    feed() {
      const t = tagged();
      const { repo } = t;
      checkSignatures(t);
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
        checkSetup(got(names.setup));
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
      // everything is looked at before the first thing is removed
      const list = (dir) => (existsSync(path.join(folder, dir)) ? readdirSync(path.join(folder, dir)) : []);
      const begun = existsSync(removingFile) ? readJson(removingFile) : {};
      if (begun.folder && !new RegExp(`^source-${UUID}$`).test(begun.folder))
        throw new Error("removing.json is not from these steps; nothing was removed");
      const strange = Object.keys(ours).flatMap((dir) =>
        list(dir)
          .filter((name) => !isOurs(dir, name) && !(dir === "." && name === begun.folder))
          .map((name) => path.join(folder, dir, name)),
      );
      if (strange.length) throw new Error(`not from these steps, so nothing was removed: ${strange.join(", ")}`);
      let retired = begun.folder && path.join(folder, begun.folder);
      if (retired && existsSync(retired) && !begun.checked) {
        // stopped while Git still knew it: put back, and looked at again like any other
        if (existsSync(source)) throw new Error(`${source} and ${retired} are both there; nothing was removed`);
        renameSync(retired, source);
      }
      const registered = buildWorktree(owner.commit);
      if (existsSync(onMac)) mac.remove(owner.id);

      // Node removes the links pnpm sets and does not follow them; `git worktree remove` would stop halfway at a
      // path too long for it. Moved away first, the worktree is there or gone, never half of it. The name it gets
      // is new and written down before, so no folder of somebody else is taken for it.
      if (registered) {
        const name = `source-${randomUUID()}`;
        retired = path.join(folder, name);
        writeJson(removingFile, { folder: name });
        if (existsSync(source)) renameSync(source, retired);
        git("worktree", "remove", source);
        writeJson(removingFile, { folder: name, checked: true });
      }
      if (retired) rmSync(path.toNamespacedPath(retired), { recursive: true, force: true, maxRetries: 5 });
      for (const dir of Object.keys(ours)) {
        // (the owner's mark goes last: until then `clean` can be repeated)
        const names = list(dir).filter((name) => isOurs(dir, name) && name !== path.basename(ownerFile));
        for (const name of names) rmSync(path.join(folder, dir, name));
        if (dir === ".") rmSync(ownerFile);
        if (existsSync(path.join(folder, dir))) rmdirSync(path.join(folder, dir)); // (only when empty)
      }
      log(`CLEANED ${version}`);
    },
  };
  return steps;
}
