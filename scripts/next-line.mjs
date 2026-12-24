// What a release of Quattro Next (branch `master`) is, and how its installers find newer ones.
//
// The app before it reads GitHub's "latest" release (`latest.json`) to update itself. A release of Next is therefore
// a pre-release, never the latest one, and holds no file of that name. Next reads `next.json` in the release `next`,
// which stands still: each release puts its list there last, once everything it names can be downloaded.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO = "ShunL12324/quattro";
export const BRANCH = "master";
export const LIST = "next.json";
export const tagOf = (version) => `next-v${version}`;
export const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** By platform, as the updater names it: how the bundler calls the files, and what they are called in a release. */
export const PLATFORMS = {
  "windows-x86_64": {
    triple: "x86_64-pc-windows-msvc",
    files: { "nsis/*_x64-setup.exe": "x64-setup.exe", "nsis/*_x64-setup.exe.sig": "x64-setup.exe.sig" },
    update: "x64-setup.exe",
  },
  "darwin-aarch64": {
    triple: "aarch64-apple-darwin",
    files: {
      "dmg/*.dmg": "aarch64.dmg",
      "macos/*.app.tar.gz": "aarch64.app.tar.gz",
      "macos/*.app.tar.gz.sig": "aarch64.app.tar.gz.sig",
    },
    update: "aarch64.app.tar.gz",
  },
};
export const nameOf = (version, file) => `quattro-next_${version}_${file}`;

const parts = (version) => version.split(".").map(Number);

/** Why this may not be released, or null. `behind`: commits of origin/master not in it. `now`: the version so far. */
export function refusal({ branch, version, behind = 0, now }) {
  if (branch !== BRANCH) return `Quattro Next is released from \`${BRANCH}\`, this is \`${branch}\``;
  if (!/^\d+\.\d+\.\d+$/.test(version)) return `${version} is no version: x.y.z`;
  if (version.startsWith("0.1.")) return "0.1.x is the app before Quattro Next, released from `stable`";
  if (behind > 0) return `origin/${BRANCH} has ${behind} commit(s) not here: pull first`;
  if (now) {
    const [a, b] = [parts(version), parts(now)];
    const i = a.findIndex((n, at) => n !== b[at]);
    if (i >= 0 && a[i] < b[i]) return `${version} is older than ${now}: nobody would get it`;
  }
  return null;
}

/** Everywhere the version is written: the first one in the file. */
const VERSIONS = {
  "app/src-tauri/tauri.conf.json": /"version": "[^"]*"/,
  "app/package.json": /"version": "[^"]*"/,
  "app/src-tauri/Cargo.toml": /^version = "[^"]*"/m,
  "core/Cargo.toml": /^version = "[^"]*"/m,
};

export const versionNow = () => JSON.parse(readFileSync(join(root, "app/src-tauri/tauri.conf.json"), "utf8")).version;

export function setVersion(version) {
  for (const [file, where] of Object.entries(VERSIONS)) {
    const path = join(root, file);
    const text = readFileSync(path, "utf8");
    if (!where.test(text)) throw new Error(`no version in ${file}`);
    writeFileSync(
      path,
      text.replace(where, (line) => line.replace(/[^"]*"$/, `${version}"`)),
    );
  }
}

/** Copies what `tauri build` made for `triple` to `out`, under the names it has in a release. */
export function collect(triple, version, out, bundle = join(root, "target", triple, "release/bundle")) {
  const platform = Object.values(PLATFORMS).find((p) => p.triple === triple);
  if (!platform) throw new Error(`no release for ${triple}`);
  mkdirSync(out, { recursive: true });
  return Object.entries(platform.files).map(([from, to]) => {
    const [folder, pattern] = from.split("/");
    const end = pattern.slice(1);
    const dir = join(bundle, folder);
    // (an older build may still lie beside it)
    const found = (existsSync(dir) ? readdirSync(dir) : []).filter(
      (f) => f.endsWith(end) && (!/\d+\.\d+\.\d+/.test(f) || f.includes(`_${version}_`)),
    );
    if (found.length !== 1) throw new Error(`${from}: ${found.length} files in ${dir}`);
    copyFileSync(join(dir, found[0]), join(out, nameOf(version, to)));
    return nameOf(version, to);
  });
}

/** The list the installed apps read, from the signatures in `dir`. `url`: where the files of the version are. */
export function list(version, dir, url = `https://github.com/${REPO}/releases/download/${tagOf(version)}`) {
  const platforms = Object.entries(PLATFORMS).map(([name, p]) => {
    const file = nameOf(version, p.update);
    return [name, { url: `${url}/${file}`, signature: readFileSync(join(dir, `${file}.sig`), "utf8").trim() }];
  });
  return { version, pub_date: new Date().toISOString(), platforms: Object.fromEntries(platforms) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [what, ...args] = process.argv.slice(2);
  if (what === "collect") {
    // next-line.mjs collect <triple> <out>
    for (const file of collect(args[0], versionNow(), args[1])) {
      const sum = createHash("sha256")
        .update(readFileSync(join(args[1], file)))
        .digest("hex");
      console.log(`${sum}  ${file}`);
    }
  } else if (what === "list") {
    // next-line.mjs list <version> <folder with the signatures>
    writeFileSync(join(args[1], LIST), JSON.stringify(list(args[0], args[1]), null, 2) + "\n");
  } else if (what === "check") {
    // next-line.mjs check <branch> <tag>: the workflow's own look at what it was asked to release
    const version = versionNow();
    const no =
      refusal({ branch: args[0], version }) ?? (args[1] === tagOf(version) ? null : `${args[1]} holds ${version}`);
    if (no) {
      console.error(no);
      process.exit(1);
    }
  } else {
    console.error("usage: node scripts/next-line.mjs collect|list|check …");
    process.exit(1);
  }
}
