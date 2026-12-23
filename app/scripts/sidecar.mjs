// Builds the core in release mode and puts it where Tauri bundles it beside the app:
// src-tauri/binaries/quattro-<target triple>[.exe] (`bundle.externalBin` in tauri.release.conf.json).
// A target `tauri build` names is passed on, so the core and the app share one target/<triple>/.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const named = process.env.TAURI_ENV_TARGET_TRIPLE;
const target = named || execFileSync("rustc", ["--print", "host-tuple"], { encoding: "utf8" }).trim();
const file = target.includes("windows") ? "quattro.exe" : "quattro";

const args = ["build", "--release", "-p", "quattro-core", "--bin", "quattro"];
if (named) args.push("--target", named);
execFileSync("cargo", args, { cwd: root, stdio: "inherit" });

const { target_directory } = JSON.parse(
  execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], { cwd: root, encoding: "utf8" }),
);
const dest = join(root, "app", "src-tauri", "binaries", file.replace("quattro", `quattro-${target}`));
mkdirSync(dirname(dest), { recursive: true });
copyFileSync(join(target_directory, ...(named ? [named] : []), "release", file), dest);
console.log(`core: ${dest}`);
