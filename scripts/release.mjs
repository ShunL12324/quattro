// Cuts a release: node scripts/release.mjs <version>
// Sets the version everywhere it is written, commits, tags vX.Y.Z and pushes, then starts the Release
// workflow (.github/workflows/release.yml) on master for that tag (needs the GitHub CLI, gh).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const version = process.argv[2]?.replace(/^v/, "");
if (!version || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
  console.error("usage: node scripts/release.mjs <x.y.z>");
  process.exit(1);
}
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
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
// on master, not the tag: that is where the workflow's build cache lives
execFileSync("gh", ["workflow", "run", "release.yml", "--ref", "master", "-f", `tag=v${version}`], {
  cwd: root,
  stdio: "inherit",
});
console.log(`v${version} pushed; the Release workflow builds and publishes it.`);
