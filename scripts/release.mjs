// Cuts a release of the stable line: node scripts/release.mjs <version> [--github], in a checkout of `stable`
// Sets the version everywhere it is written, commits, tags vX.Y.Z and pushes. The installers are then built
// on our own computers and uploaded by hand; with --github, the Release workflow
// (.github/workflows/release.yml) builds and publishes them instead (needs the GitHub CLI, gh).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { LINE, refusal } from "./release-line.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const onGithub = args.includes("--github");
const version = args.find((arg) => !arg.startsWith("--"))?.replace(/^v/, "");
if (!version || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
  console.error("usage: node scripts/release.mjs <x.y.z> [--github]");
  process.exit(1);
}
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const branch = git("rev-parse", "--abbrev-ref", "HEAD");
let no = refusal({ branch, version });
if (!no) {
  git("fetch", "-q", "origin");
  // (not there before the line's first push)
  const known = git("branch", "-r", "--list", `origin/${LINE.branch}`);
  const behind = known ? Number(git("rev-list", "--count", `HEAD..origin/${LINE.branch}`)) : 0;
  no = refusal({ branch, version, behind });
}
if (no) {
  console.error(no);
  process.exit(1);
}
if (git("status", "--porcelain")) {
  console.error("the working tree has changes; commit them first");
  process.exit(1);
}

const json = (file) => {
  const path = join(root, file);
  const data = JSON.parse(readFileSync(path, "utf8"));
  data.version = version;
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
};
// the package's own version line (the first `version = ` in the file)
const cargo = (file) => {
  const path = join(root, file);
  writeFileSync(path, readFileSync(path, "utf8").replace(/^version = ".*"$/m, `version = "${version}"`));
};

json("apps/gui/src-tauri/tauri.conf.json");
json("apps/gui/package.json");
cargo("crates/quattro/Cargo.toml");
cargo("apps/gui/src-tauri/Cargo.toml");
execFileSync("cargo", ["update", "--workspace"], { cwd: root, stdio: "inherit" });

git("add", "-A");
git("commit", "-m", `release v${version}`);
git("tag", `v${version}`);
execFileSync("git", ["push", "--atomic", "origin", "HEAD", `v${version}`], { cwd: root, stdio: "inherit" });
if (onGithub) {
  // on the branch, not the tag: that is where the workflow's build cache lives
  execFileSync("gh", ["workflow", "run", "release.yml", "--ref", LINE.branch, "-f", `tag=v${version}`], {
    cwd: root,
    stdio: "inherit",
  });
  console.log(`v${version} pushed; the Release workflow builds and publishes it.`);
} else {
  console.log(`v${version} pushed; build it on our computers now, nothing is started on GitHub.`);
}
