// Releases Quattro Next: node scripts/next-release.mjs <x.y.z>, on `master` with nothing uncommitted.
// Sets the version, commits, tags `next-vX.Y.Z`, pushes both and starts .github/workflows/next.yml, which builds,
// signs and publishes a pre-release; installed apps offer it from then on. (Needs the GitHub CLI, gh.)
//
//   node scripts/next-release.mjs --dry-run    builds and signs what is on origin/master into a draft that is deleted
//   node scripts/next-release.mjs --packages   the same, but the draft stays, for the packages to be fetched from it
//     (gh release download next-dry-run-<run>, then gh release delete next-dry-run-<run>)
import { execFileSync } from "node:child_process";

import { BRANCH, refusal, REPO, root, setVersion, tagOf, versionNow } from "./next-line.mjs";

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, stdio: "inherit" });
const workflow = (...fields) =>
  run("gh", "workflow", "run", "next.yml", "-R", REPO, "--ref", BRANCH, ...fields.flatMap((f) => ["-f", f]));

const stop = (why) => {
  console.error(why);
  process.exit(1);
};

const version = process.argv[2]?.replace(/^v/, "");
if (version === "--dry-run" || version === "--packages") {
  workflow("dry_run=true", `keep=${version === "--packages"}`);
  process.exit(0);
}
if (!version) stop("usage: node scripts/next-release.mjs <x.y.z> | --dry-run | --packages");
if (git("status", "--porcelain")) stop("the working tree has changes; commit them first");
git("fetch", "-q", "--tags", "origin");
const no = refusal({
  branch: git("rev-parse", "--abbrev-ref", "HEAD"),
  version,
  behind: Number(git("rev-list", "--count", `HEAD..origin/${BRANCH}`)),
  now: versionNow(),
});
if (no) stop(no);
if (git("tag", "--list", tagOf(version))) stop(`${tagOf(version)} is released already`);

if (version !== versionNow()) {
  setVersion(version);
  run("cargo", "update", "--workspace", "--offline");
  run("git", "commit", "-qam", `Quattro Next ${version}`);
}
git("tag", tagOf(version));
run("git", "push", "--atomic", "origin", "HEAD", tagOf(version));
workflow(`tag=${tagOf(version)}`);
console.log(`${tagOf(version)} is pushed; the workflow builds and publishes it.`);
