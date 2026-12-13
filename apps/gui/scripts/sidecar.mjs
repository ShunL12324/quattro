// Builds the quattro daemon/CLI in release mode and puts it where Tauri bundles it as a sidecar:
// src-tauri/binaries/quattro-<target triple>[.exe] (see `bundle.externalBin` in tauri.release.conf.json).
// The target is the one `tauri build` is building for, or this machine's. A target `tauri build` names
// is always passed on, even when it is this machine's, so the daemon lands in the same
// target/<triple>/ as the app and the crates both use compile once.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const host = execFileSync("rustc", ["--print", "host-tuple"], { encoding: "utf8" }).trim();
const named = process.env.TAURI_ENV_TARGET_TRIPLE;
const target = named || host;
const ext = target.includes("windows") ? ".exe" : "";

const args = ["build", "--release", "-p", "quattro"];
if (named) args.push("--target", named);
execFileSync("cargo", args, { cwd: root, stdio: "inherit" });

const built = join(root, "target", ...(named ? [named] : []), "release", `quattro${ext}`);
const dest = join(root, "apps", "gui", "src-tauri", "binaries", `quattro-${target}${ext}`);
mkdirSync(dirname(dest), { recursive: true });
copyFileSync(built, dest);
console.log(`sidecar: ${dest}`);
